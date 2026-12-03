import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AggregateTask, SingleTask } from '@shared/engine-protocol';
import { imagesManifest, type ImageOptions } from '@shared/tools/images';
import { imagesToPdfManifest } from '@shared/tools/images-to-pdf';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';

// Runs the real engine code against real (generated) images.

let dir: string;
let photo: string; // 1600×1200 noisy JPEG with EXIF orientation 6 (displays as 1200×1600)
let flat: string; // PNG with transparency
let broken: string; // truncated JPEG
let speckle: string; // 320×240 noise as PNG: incompressible
let taskCount = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-images-'));
  photo = join(dir, 'photo.jpg');
  flat = join(dir, 'flat.png');
  broken = join(dir, 'broken.jpg');
  speckle = join(dir, 'speckle.png');

  await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: '#888888',
      noise: { type: 'gaussian', mean: 128, sigma: 40 },
    },
  })
    .jpeg({ quality: 95 })
    .withMetadata({ orientation: 6 })
    .toFile(photo);

  await sharp({
    create: {
      width: 400,
      height: 300,
      channels: 4,
      background: { r: 200, g: 30, b: 30, alpha: 0.5 },
    },
  })
    .png()
    .toFile(flat);

  await sharp({
    create: {
      width: 320,
      height: 240,
      channels: 3,
      background: '#888888',
      noise: { type: 'gaussian', mean: 128, sigma: 60 },
    },
  })
    .png()
    .toFile(speckle);

  const bytes = await readFile(photo);
  await writeFile(broken, bytes.subarray(0, 3000));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const context = (signal?: AbortSignal) => testContext({ signal });

function imageTask(
  inputPath: string,
  outputName: string,
  options: Partial<ImageOptions>,
): SingleTask {
  taskCount += 1;
  return {
    kind: 'single',
    taskId: `t${taskCount}`,
    toolId: 'images',
    jobId: `j${taskCount}`,
    inputPath,
    outputPath: join(dir, 'output', outputName),
    options: { ...imagesManifest.defaults, skipIfNotSmaller: false, ...options },
  };
}

describe('image processor', () => {
  it('bakes in EXIF orientation and strips metadata by default', async () => {
    const task = imageTask(photo, 'upright.jpg', {});
    const ctx = context();
    const outcome = await runTask(task, ctx);
    expect(outcome.status).toBe('done');

    const meta = await sharp(task.outputPath).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 1600]);
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
    expect((await stat(task.outputPath)).size).toBe(
      outcome.status === 'done' ? outcome.outputBytes : -1,
    );
    expect(ctx.values.at(-1)).toBe(1);
    expect(existsSync(`${task.outputPath}.partial`)).toBe(false);
  });

  it('keeps metadata when asked', async () => {
    const task = imageTask(photo, 'with-meta.jpg', { keepMetadata: true });
    expect((await runTask(task, context())).status).toBe('done');
    const meta = await sharp(task.outputPath).metadata();
    expect(meta.exif).toBeDefined();
    // Orientation is applied to the pixels, so the tag must not rotate it again.
    expect([meta.autoOrient.width, meta.autoOrient.height]).toEqual([1200, 1600]);
  });

  it('converts formats and flattens transparency for JPEG', async () => {
    const webp = imageTask(flat, 'flat.webp', { format: 'webp' });
    expect((await runTask(webp, context())).status).toBe('done');
    expect(await sharp(webp.outputPath).metadata()).toMatchObject({
      format: 'webp',
      hasAlpha: true,
    });

    const jpeg = imageTask(flat, 'flat.jpg', { format: 'jpeg' });
    expect((await runTask(jpeg, context())).status).toBe('done');
    const { data } = await sharp(jpeg.outputPath).raw().toBuffer({ resolveWithObject: true });
    // 50% red over white, not over black.
    expect(data[0]).toBeGreaterThan(200);
    expect(data[1]).toBeGreaterThan(100);
  });

  it('resizes to fit and crops to an aspect ratio', async () => {
    const fit = imageTask(photo, 'fit.jpg', {
      resize: { mode: 'fit', maxWidth: 600, maxHeight: 600 },
    });
    await runTask(fit, context());
    const fitted = await sharp(fit.outputPath).metadata();
    expect([fitted.width, fitted.height]).toEqual([450, 600]);

    const square = imageTask(photo, 'square.jpg', {
      crop: { mode: 'aspect', ratioW: 1, ratioH: 1, anchor: 'attention' },
      resize: { mode: 'percent', percent: 50 },
    });
    await runTask(square, context());
    const cropped = await sharp(square.outputPath).metadata();
    expect([cropped.width, cropped.height]).toEqual([600, 600]);
  });

  it('meets a byte target, scaling dimensions only as far as needed', async () => {
    const targetBytes = 60 * 1024;
    const task = imageTask(photo, 'target.jpg', { format: 'jpeg', quality: 90, targetBytes });
    const outcome = await runTask(task, context());
    expect(outcome).toMatchObject({ status: 'done' });
    expect((await stat(task.outputPath)).size).toBeLessThanOrEqual(targetBytes);
    // Noise this dense cannot fit at full size, so the note must say it was scaled.
    expect(outcome.status === 'done' && outcome.detail).toMatch(/Scaled to \d+%/);
    expect(outcome.status === 'done' && outcome.warning).toBeFalsy();
  });

  it('writes its best effort and says so when a target is unreachable', async () => {
    const task = imageTask(speckle, 'impossible.png', { format: 'png', targetBytes: 1024 });
    const outcome = await runTask(task, context());
    expect(outcome).toMatchObject({ status: 'done', code: 'best-effort', warning: true });
    expect(outcome.status === 'done' && outcome.detail).toMatch(/Target not reached/);
    expect((await stat(task.outputPath)).size).toBeGreaterThan(1024);
  });

  it('skips, writing nothing, when the result is not smaller', async () => {
    const settings = { lossless: true, quality: 100 } as const;
    const first = imageTask(flat, 'optimal.png', settings);
    expect((await runTask(first, context())).status).toBe('done');

    // The same lossless settings cannot improve on their own output.
    const again = imageTask(first.outputPath, 'optimal-again.png', {
      ...settings,
      skipIfNotSmaller: true,
    });
    const outcome = await runTask(again, context());
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    expect(existsSync(again.outputPath)).toBe(false);
  });

  it('fails cleanly on a damaged file instead of throwing', async () => {
    const task = imageTask(broken, 'broken.jpg', {});
    const outcome = await runTask(task, context());
    expect(outcome.status).toBe('failed');
    expect(existsSync(task.outputPath)).toBe(false);
    expect(existsSync(`${task.outputPath}.partial`)).toBe(false);
  });

  it('fails cleanly when the input has vanished', async () => {
    const outcome = await runTask(imageTask(join(dir, 'gone.jpg'), 'gone.jpg', {}), context());
    expect(outcome).toMatchObject({ status: 'failed' });
  });

  it('reports cancellation and leaves nothing behind', async () => {
    const controller = new AbortController();
    controller.abort();
    const task = imageTask(photo, 'cancelled.jpg', {});
    const outcome = await runTask(task, context(controller.signal));
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(existsSync(task.outputPath)).toBe(false);
  });

  it('never touches the original', async () => {
    const before = await readFile(photo);
    await runTask(imageTask(photo, 'again.jpg', { quality: 40 }), context());
    expect(Buffer.compare(before, await readFile(photo))).toBe(0);
  });
});

describe('images to PDF', () => {
  function pdfTask(inputs: string[], name: string, options: object = {}): AggregateTask {
    taskCount += 1;
    return {
      kind: 'aggregate',
      taskId: `t${taskCount}`,
      toolId: 'images-to-pdf',
      inputs: inputs.map((inputPath, index) => ({ jobId: `p${taskCount}-${index}`, inputPath })),
      outputPath: join(dir, 'output', name),
      options: { ...imagesToPdfManifest.defaults, ...options },
    };
  }

  it('makes one page per image, in order, sized to each image', async () => {
    const task = pdfTask([photo, flat, photo], 'album.pdf');
    const ctx = context();
    const outcome = await runTask(task, ctx);
    expect(outcome.status).toBe('done');

    const pdf = await PDFDocument.load(await readFile(task.outputPath));
    expect(pdf.getPageCount()).toBe(3);
    // 96 dpi → 72 dpi; the rotated photo is 1200×1600 px once upright.
    expect(pdf.getPage(0).getSize()).toEqual({ width: 900, height: 1200 });
    expect(pdf.getPage(1).getSize()).toEqual({ width: 300, height: 225 });
    expect(ctx.values.filter((value) => value === 1)).toHaveLength(3);
  });

  it('lays images out on A4 and shrinks the file when re-encoding', async () => {
    const original = pdfTask([photo], 'a4.pdf', { pageSize: 'a4', marginMm: 10 });
    const small = pdfTask([photo], 'a4-small.pdf', {
      pageSize: 'a4',
      marginMm: 10,
      recompress: true,
      quality: 30,
    });
    const first = await runTask(original, context());
    const second = await runTask(small, context());
    expect(first.status).toBe('done');
    expect(second.status).toBe('done');

    const pdf = await PDFDocument.load(await readFile(original.outputPath));
    const { width, height } = pdf.getPage(0).getSize();
    expect(width).toBeCloseTo(595.28);
    expect(height).toBeCloseTo(841.89);
    expect((await stat(small.outputPath)).size).toBeLessThan(
      (await stat(original.outputPath)).size,
    );
  });

  it('names the image that could not be read and writes no PDF', async () => {
    const task = pdfTask([photo, broken], 'bad.pdf');
    const outcome = await runTask(task, context());
    expect(outcome).toMatchObject({ status: 'failed', jobId: task.inputs[1]!.jobId });
    expect(outcome.status === 'failed' && outcome.detail).toContain('broken.jpg');
    expect(existsSync(task.outputPath)).toBe(false);
  });
});

describe('output folder hygiene', () => {
  it('leaves no partial files after the whole suite', async () => {
    const leftovers = (await readdir(join(dir, 'output'))).filter((name) =>
      name.endsWith('.partial'),
    );
    expect(leftovers).toEqual([]);
  });
});
