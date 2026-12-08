import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { decode as decodeBmpFile } from 'bmp-ts';
import decodeIcoFile from 'decode-ico';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AggregateTask, Outcome, SingleTask } from '@shared/engine-protocol';
import { IMAGE_PRESETS, imagesManifest, type ImageOptions } from '@shared/tools/images';
import { imagesToPdfManifest } from '@shared/tools/images-to-pdf';
import { decodeBmp, encodeBmp } from '../src/engine/processors/images/bmp';
import { decodeIco, encodeIco, icoSizesFor } from '../src/engine/processors/images/ico';
import { encodingFor } from '../src/engine/processors/images/pipeline';
import { embedIccInPng } from '../src/engine/processors/images/png-icc';
import { openImage, openSource, pixelsToInput } from '../src/engine/processors/images/source';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';

// Converting, compressing and resizing are independent, and every format the
// tool advertises really is read and written. Real engine, generated images.

const QUADRANTS = { topLeft: [220, 40, 40], topRight: [40, 180, 60], bottomLeft: [40, 70, 220] };

let dir: string;
let roughJpeg: string; // very low quality: almost any re-encode comes out larger
let photoPng: string;
let alphaPng: string;
let logoSvg: string;
let quadBmp: string;
let iconIco: string;
let count = 0;

function quadrantPixels(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const top = y < height / 2;
      const left = x < width / 2;
      const colour = top
        ? left
          ? QUADRANTS.topLeft
          : QUADRANTS.topRight
        : left
          ? QUADRANTS.bottomLeft
          : [240, 240, 240];
      pixels.set(colour, (y * width + x) * 3);
    }
  }
  return pixels;
}

const noise = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#808080',
      noise: { type: 'gaussian', mean: 128, sigma: 45 },
    },
  });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-formats-'));
  roughJpeg = join(dir, 'rough.jpg');
  photoPng = join(dir, 'photo.png');
  alphaPng = join(dir, 'alpha.png');
  logoSvg = join(dir, 'logo.svg');
  quadBmp = join(dir, 'quad.bmp');
  iconIco = join(dir, 'icon.ico');

  await noise(300, 200).jpeg({ quality: 5 }).toFile(roughJpeg);
  await noise(200, 150).png().toFile(photoPng);
  await sharp({
    create: { width: 40, height: 30, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } },
  })
    .png()
    .toFile(alphaPng);
  await writeFile(
    logoSvg,
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50">' +
      '<rect width="100" height="50" fill="#1050c0"/><circle cx="25" cy="25" r="20" fill="#ffcc00"/></svg>',
  );
  await writeFile(quadBmp, encodeBmp(quadrantPixels(64, 48), 64, 48, 3));
  const frame = async (size: number) => ({
    size,
    png: await sharp(quadrantPixels(size, size), {
      raw: { width: size, height: size, channels: 3 },
    })
      .ensureAlpha()
      .png()
      .toBuffer(),
  });
  await writeFile(iconIco, encodeIco([await frame(16), await frame(48)]));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const context = () => testContext();

/** Runs the image tool exactly as the app does, including choosing the output extension. */
async function convert(
  inputPath: string,
  options: Partial<ImageOptions>,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const merged = { ...imagesManifest.defaults, ...options };
  const outputPath = join(
    dir,
    'output',
    `${count}${imagesManifest.outputExt(extname(inputPath), merged)}`,
  );
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'images',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: merged,
  };
  return { outcome: await runTask(task, context()), outputPath };
}

async function pixelAt(path: string, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return Array.from(data.subarray(at, at + 3));
}

const near = (actual: number[], expected: number[], tolerance = 12): boolean =>
  actual.every((value, index) => Math.abs(value - expected[index]!) <= tolerance);

describe('converting and compressing are independent', () => {
  it('always writes a conversion, even when it comes out larger', async () => {
    // The reported bug: JPG → WebP was skipped as "not smaller".
    const { outcome, outputPath } = await convert(roughJpeg, {
      format: 'webp',
      skipIfNotSmaller: true,
    });
    expect(outcome.status).toBe('done');
    expect((await sharp(outputPath).metadata()).format).toBe('webp');
    // Prove this really is the case that used to be skipped.
    expect((await stat(outputPath)).size).toBeGreaterThan((await stat(roughJpeg)).size);
  });

  it('still skips a pure re-compression that does not help', async () => {
    const { outcome, outputPath } = await convert(roughJpeg, {
      format: 'keep',
      quality: 95,
      skipIfNotSmaller: true,
    });
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('treats choosing the format a file already has as re-compression', async () => {
    const { outcome } = await convert(roughJpeg, { format: 'jpeg', quality: 95 });
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
  });

  it('always writes a resized or cropped file', async () => {
    const resized = await convert(roughJpeg, {
      quality: 100,
      resize: { mode: 'percent', percent: 90 },
    });
    expect(resized.outcome.status).toBe('done');
    const cropped = await convert(roughJpeg, {
      quality: 100,
      crop: { mode: 'aspect', ratioW: 1, ratioH: 1, anchor: 'center' },
    });
    expect(cropped.outcome.status).toBe('done');
    expect(await sharp(cropped.outputPath).metadata()).toMatchObject({ width: 200, height: 200 });
  });

  it('with compression off, converts at high quality and ignores compression settings', async () => {
    const { outcome, outputPath } = await convert(roughJpeg, {
      format: 'jpeg',
      compress: false,
      // All of these belong to compression and must have no effect.
      quality: 1,
      targetBytes: 1024,
      skipIfNotSmaller: true,
    });
    expect(outcome.status).toBe('done');
    expect(outcome.status === 'done' && outcome.detail).toBeFalsy();
    expect(await sharp(outputPath).metadata()).toMatchObject({ width: 300, height: 200 });
    expect((await stat(outputPath)).size).toBeGreaterThan(1024);
  });

  it('with compression off, PNG output keeps full colour; with it on, the palette is reduced', async () => {
    const faithful = await convert(roughJpeg, { format: 'png', compress: false });
    const compressed = await convert(roughJpeg, { format: 'png', compress: true, quality: 60 });
    // Byte 25 of a PNG is its colour type: 2 = full colour, 3 = palette.
    expect((await readFile(faithful.outputPath))[25]).toBe(2);
    expect((await readFile(compressed.outputPath))[25]).toBe(3);
    expect((await stat(compressed.outputPath)).size).toBeLessThan(
      (await stat(faithful.outputPath)).size,
    );
  });

  it('lossless PNG output is pixel-identical to its source', async () => {
    const lossless = IMAGE_PRESETS.find((preset) => preset.id === 'lossless')!.options;
    const { outcome, outputPath } = await convert(photoPng, {
      ...lossless,
      skipIfNotSmaller: false,
    });
    expect(outcome.status).toBe('done');
    const before = await sharp(photoPng).raw().toBuffer();
    const after = await sharp(outputPath).raw().toBuffer();
    expect(Buffer.compare(before, after)).toBe(0);
  });

  it('picks faithful encoder settings when compression is off', () => {
    const off = { ...imagesManifest.defaults, compress: false, quality: 10, lossless: true };
    expect(encodingFor(off, 'jpeg')).toEqual({ quality: 92, lossless: false });
    expect(encodingFor(off, 'webp')).toEqual({ quality: 90, lossless: false });
    expect(encodingFor(off, 'png')).toMatchObject({ lossless: true });
    const on = { ...imagesManifest.defaults, quality: 55, lossless: true, targetBytes: 5000 };
    expect(encodingFor(on, 'webp')).toEqual({ quality: 55, lossless: false });
  });

  it('still loads options saved before the compression switch existed', () => {
    const { compress: _removed, ...saved } = imagesManifest.defaults;
    const parsed = imagesManifest.optionsSchema.safeParse({ ...saved, targetBytes: 1048576 });
    expect(parsed.success && parsed.data).toMatchObject({ compress: true, targetBytes: 1048576 });
  });

  it('refuses to run options that would change nothing', () => {
    const nothing = { ...imagesManifest.defaults, compress: false, keepMetadata: true };
    expect(imagesManifest.validate?.(nothing)).toMatch(/Nothing to do/);
    expect(imagesManifest.validate?.({ ...nothing, format: 'webp' })).toBeNull();
    expect(imagesManifest.validate?.({ ...nothing, keepMetadata: false })).toBeNull();
    expect(imagesManifest.validate?.(imagesManifest.defaults)).toBeNull();
  });
});

describe('output naming', () => {
  const ext = (input: string, options: Partial<ImageOptions> = {}) =>
    imagesManifest.outputExt(input, { ...imagesManifest.defaults, ...options });

  it('keeps a file’s own extension when its format is kept', () => {
    expect(ext('.JPEG')).toBe('.JPEG');
    expect(ext('.jfif')).toBe('.jfif');
    expect(ext('.bmp')).toBe('.bmp');
    expect(ext('.ico')).toBe('.ico');
  });

  it('falls back to a writable format for read-only ones', () => {
    expect(ext('.heic')).toBe('.jpg');
    expect(ext('.HEIF')).toBe('.jpg');
    expect(ext('.svg')).toBe('.png');
  });

  it('uses the chosen format’s extension otherwise', () => {
    expect(ext('.heic', { format: 'webp' })).toBe('.webp');
    expect(ext('.png', { format: 'tiff' })).toBe('.tif');
    expect(ext('.png', { format: 'ico' })).toBe('.ico');
  });

  it('accepts every extension it claims to', () => {
    for (const extension of ['.heic', '.heif', '.bmp', '.svg', '.ico', '.jfif', '.tiff', '.avif']) {
      expect(imagesManifest.accepts).toContain(extension);
    }
  });
});

describe('BMP', () => {
  it('round-trips pixels through its own encoder and decoder', () => {
    const decoded = decodeBmp(encodeBmp(quadrantPixels(5, 3), 5, 3, 3));
    expect(decoded).toMatchObject({ width: 5, height: 3, hasAlpha: false });
    // 5 px wide rows need padding: this is where a row-stride mistake would show.
    expect(Array.from(decoded.data.subarray(0, 3))).toEqual(QUADRANTS.topLeft);
    expect(Array.from(decoded.data.subarray(4 * 4, 4 * 4 + 3))).toEqual(QUADRANTS.topRight);
    expect(Array.from(decoded.data.subarray(2 * 5 * 4, 2 * 5 * 4 + 3))).toEqual(
      QUADRANTS.bottomLeft,
    );
  });

  it('reads a BMP the right way up', async () => {
    const { outcome, outputPath } = await convert(quadBmp, { format: 'png', compress: false });
    expect(outcome.status).toBe('done');
    expect(await sharp(outputPath).metadata()).toMatchObject({
      format: 'png',
      width: 64,
      height: 48,
      hasAlpha: false,
    });
    expect(await pixelAt(outputPath, 2, 2)).toEqual(QUADRANTS.topLeft);
    expect(await pixelAt(outputPath, 60, 2)).toEqual(QUADRANTS.topRight);
    expect(await pixelAt(outputPath, 2, 44)).toEqual(QUADRANTS.bottomLeft);
  });

  it('writes a BMP other software can read, with transparency on white', async () => {
    const { outcome, outputPath } = await convert(alphaPng, { format: 'bmp', compress: false });
    expect(outcome.status).toBe('done');
    const bmp = decodeBmpFile(await readFile(outputPath), { toRGBA: true });
    expect(bmp).toMatchObject({ width: 40, height: 30, bitPP: 24 });
    // 50% red over white, not over black.
    expect(near(Array.from(bmp.data.subarray(0, 3)), [228, 128, 128], 6)).toBe(true);
  });

  it('keeps BMP as BMP when the format is kept', async () => {
    const { outcome, outputPath } = await convert(quadBmp, {
      resize: { mode: 'percent', percent: 50 },
    });
    expect(outcome.status).toBe('done');
    expect(outputPath.endsWith('.bmp')).toBe(true);
    expect(decodeBmpFile(await readFile(outputPath))).toMatchObject({ width: 32, height: 24 });
  });
});

describe('SVG', () => {
  it('renders at its nominal size and saves as PNG when the format is kept', async () => {
    const { outcome, outputPath } = await convert(logoSvg, {});
    expect(outcome.status).toBe('done');
    expect(outcome.status === 'done' && outcome.detail).toMatch(
      /Saved as PNG: SVG cannot be written/,
    );
    expect(await sharp(outputPath).metadata()).toMatchObject({
      format: 'png',
      width: 100,
      height: 50,
    });
  });

  it('renders larger, and sharp, when asked to fit a bigger box', async () => {
    const { outcome, outputPath } = await convert(logoSvg, {
      format: 'png',
      compress: false,
      resize: { mode: 'fit', maxWidth: 1000, maxHeight: 1000 },
    });
    expect(outcome.status).toBe('done');
    expect(await sharp(outputPath).metadata()).toMatchObject({ width: 1000, height: 500 });
    // A pixel just inside the circle's edge is pure fill colour, not a blur
    // of the two: the shape was drawn at this size, not upscaled.
    expect(near(await pixelAt(outputPath, 250, 60), [255, 204, 0], 3)).toBe(true);
    expect(near(await pixelAt(outputPath, 250, 40), [16, 80, 192], 3)).toBe(true);
  });
});

describe('ICO', () => {
  it('chooses icon sizes that fit the source', () => {
    expect(icoSizesFor(1024)).toEqual([16, 24, 32, 48, 64, 128, 256]);
    expect(icoSizesFor(100)).toEqual([16, 24, 32, 48, 64]);
    expect(icoSizesFor(8)).toEqual([16]);
  });

  it('writes a multi-size icon that keeps transparency', async () => {
    const { outcome, outputPath } = await convert(photoPng, { format: 'ico', compress: false });
    expect(outcome.status).toBe('done');
    const frames = decodeIcoFile(await readFile(outputPath));
    expect(frames.map((frame) => frame.width)).toEqual([16, 24, 32, 48, 64, 128]);
    expect(frames.every((frame) => frame.width === frame.height && frame.type === 'png')).toBe(
      true,
    );
    // 200×150 fitted into a square leaves transparent bars, not black ones.
    const largest = frames.at(-1)!;
    const { data } = await sharp(Buffer.from(largest.data))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
  });

  it('reads the largest image out of an icon', async () => {
    expect(decodeIco(await readFile(iconIco))).toMatchObject({ kind: 'png' });
    const { outcome, outputPath } = await convert(iconIco, { format: 'png', compress: false });
    expect(outcome.status).toBe('done');
    expect(await sharp(outputPath).metadata()).toMatchObject({ width: 48, height: 48 });
    expect(await pixelAt(outputPath, 2, 2)).toEqual(QUADRANTS.topLeft);
  });
});

describe('GIF and TIFF output', () => {
  it.each(['gif', 'tiff'] as const)('writes %s', async (format) => {
    const { outcome, outputPath } = await convert(photoPng, { format });
    expect(outcome.status).toBe('done');
    expect(await sharp(outputPath).metadata()).toMatchObject({ format, width: 200, height: 150 });
  });
});

describe('colour profiles of decoded pixels', () => {
  it('embeds a profile in a PNG so sharp reads it back', async () => {
    const plain = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#c83c3c' },
    })
      .png()
      .toBuffer();
    const p3 = (await sharp(await sharp(plain).withIccProfile('p3').png().toBuffer()).metadata())
      .icc!;
    expect(p3.length).toBeGreaterThan(100);

    const tagged = embedIccInPng(plain, p3);
    const meta = await sharp(tagged).metadata();
    expect(meta.icc && Buffer.compare(meta.icc, p3)).toBe(0);
    expect(meta).toMatchObject({ width: 4, height: 4 });
  });

  it('converts wide-gamut pixels to sRGB instead of passing them off as sRGB', async () => {
    const p3 = (
      await sharp(
        await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } })
          .withIccProfile('p3')
          .png()
          .toBuffer(),
      ).metadata()
    ).icc!;
    const width = 8;
    const height = 8;
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data.set([200, 60, 60, 255], i);

    const untagged = await pixelsToInput({ data, width, height, hasAlpha: false });
    const tagged = await pixelsToInput({ data, width, height, hasAlpha: false, icc: p3 });
    const read = async (input: Awaited<ReturnType<typeof pixelsToInput>>) => {
      const out = await sharp(input.input, input.options).png().toBuffer();
      const raw = await sharp(out).raw().toBuffer();
      return [raw[0]!, raw[1]!, raw[2]!];
    };
    expect(await read(untagged)).toEqual([200, 60, 60]);
    // The same numbers mean a more saturated red in Display P3.
    const [r, g] = await read(tagged);
    expect(r).toBeGreaterThan(205);
    expect(g).toBeLessThan(55);
  });
});

describe('HEIC', () => {
  // HEVC cannot be encoded here, so a real sample has to be supplied:
  //   FILE_UTILS_HEIC_SAMPLE=/path/to/photo.heic npm test
  const sample = process.env.FILE_UTILS_HEIC_SAMPLE;

  it('fails cleanly on a file that only claims to be HEIC', async () => {
    const fake = join(dir, 'fake.heic');
    await writeFile(fake, 'this is not an image');
    const { outcome, outputPath } = await convert(fake, { format: 'webp' });
    expect(outcome.status).toBe('failed');
    expect(existsSync(outputPath)).toBe(false);
  });

  it.skipIf(!sample)('decodes a real HEIC and converts it', async () => {
    const source = await openSource(sample!);
    expect(source).toMatchObject({ format: 'heic', native: false });
    const decoded = await openImage(source).metadata();
    expect(decoded.width).toBeGreaterThan(0);

    const webp = await convert(sample!, { format: 'webp', compress: false });
    expect(webp.outcome.status).toBe('done');
    expect(await sharp(webp.outputPath).metadata()).toMatchObject({
      format: 'webp',
      width: decoded.width,
      height: decoded.height,
    });

    const kept = await convert(sample!, {});
    expect(kept.outputPath.endsWith('.jpg')).toBe(true);
    expect(kept.outcome.status === 'done' && kept.outcome.detail).toMatch(
      /Saved as JPEG: HEIC cannot be written/,
    );
  });
});

describe('combining the new formats into a PDF', () => {
  it('takes SVG, BMP and ICO pages, sized by their nominal dimensions', async () => {
    count += 1;
    const task: AggregateTask = {
      kind: 'aggregate',
      taskId: `t${count}`,
      toolId: 'images-to-pdf',
      inputs: [logoSvg, quadBmp, iconIco].map((inputPath, index) => ({
        jobId: `p${index}`,
        inputPath,
      })),
      outputPath: join(dir, 'output', 'mixed.pdf'),
      options: imagesToPdfManifest.defaults,
    };
    const outcome = await runTask(task, context());
    expect(outcome.status).toBe('done');
    const pdf = await PDFDocument.load(await readFile(task.outputPath));
    expect(pdf.getPageCount()).toBe(3);
    // 100×50 px SVG → 75×37.5 pt, even though it was drawn at 3× for sharpness.
    expect(pdf.getPage(0).getSize()).toEqual({ width: 75, height: 37.5 });
    expect(pdf.getPage(1).getSize()).toEqual({ width: 48, height: 36 });
    expect(pdf.getPage(2).getSize()).toEqual({ width: 36, height: 36 });
  });
});
