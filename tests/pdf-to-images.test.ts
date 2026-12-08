import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { degrees, PDFDocument, rgb } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { folderPathFor } from '@shared/output-rules';
import {
  imageSizeFor,
  MAX_IMAGE_SIDE,
  MAX_INPUT_BYTES,
  MAX_PAGE_PIXELS,
  MAX_PAGES,
  pageImageName,
  pagesToDraw,
  pdfToImagesManifest,
  type PdfToImagesOptions,
} from '@shared/tools/pdf-to-images';
import { openPdf } from '../src/engine/lib/pdfium';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';
import { protectPdf } from './helpers/pdf';

// The real processor, drawing with the bundled PDFium (WebAssembly) and
// writing with sharp. Fixtures are drawn with pdf-lib, so where each colour
// lands on the page is known exactly.

let dir: string;
let drawn: string; // 200 × 100 pt: red square bottom-left, a filled-in green form field
let turned: string; // the same page turned 90°
let twelve: string; // twelve plain pages
let count = 0;

const RED = { r: 255, g: 0, b: 0 };
const GREEN = { r: 0, g: 255, b: 0 };
const WHITE = { r: 255, g: 255, b: 255 };

async function drawnPdf(path: string, rotate = false): Promise<void> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 100]);
  if (rotate) page.setRotation(degrees(90));
  page.drawRectangle({ x: 0, y: 0, width: 50, height: 50, color: rgb(1, 0, 0) });
  const field = doc.getForm().createTextField('name');
  field.setText('');
  field.addToPage(page, {
    x: 120,
    y: 20,
    width: 60,
    height: 60,
    backgroundColor: rgb(0, 1, 0),
    borderWidth: 0,
  });
  await writeFile(path, await doc.save());
}

async function plainPdf(path: string, pages: number, size: [number, number] = [200, 100]) {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pages; n += 1) doc.addPage(size);
  await writeFile(path, await doc.save());
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdf-to-images-'));
  drawn = join(dir, 'drawn.pdf');
  turned = join(dir, 'turned.pdf');
  twelve = join(dir, 'twelve.pdf');
  await drawnPdf(drawn);
  await drawnPdf(turned, true);
  await plainPdf(twelve, 12);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(
  inputPath: string,
  changes: Partial<PdfToImagesOptions> = {},
  ctx: TestContext = testContext(),
): Promise<{ outcome: Outcome; outputPath: string; folder: string; ctx: TestContext }> {
  count += 1;
  const options = { ...pdfToImagesManifest.defaults, ...changes };
  const outputPath = join(
    dir,
    'output',
    `${count}${pdfToImagesManifest.outputExt('.pdf', options)}`,
  );
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'pdf-to-images',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options,
  };
  const outcome = await runTask(task, ctx);
  return { outcome, outputPath, folder: folderPathFor(outputPath), ctx };
}

async function pixels(path: string) {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    info,
    at(x: number, y: number) {
      const i = (y * info.width + x) * info.channels;
      return { r: data[i]!, g: data[i + 1]!, b: data[i + 2]! };
    },
  };
}

function expectLeftover(outputPath: string, folder: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
}

describe('drawing', () => {
  it('puts each colour where it is on the page, form fields included, on white', async () => {
    const { outcome, outputPath } = await run(drawn, { dpi: 72 });
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail: 'Turned the page into an image.',
    });
    const image = await pixels(outputPath);
    expect(image.info).toMatchObject({ width: 200, height: 100, format: 'raw' });
    expect(image.at(10, 90)).toEqual(RED); // the square, bottom-left
    expect(image.at(150, 50)).toEqual(GREEN); // the form field
    expect(image.at(100, 10)).toEqual(WHITE); // background
    expect(image.at(190, 5)).toEqual(WHITE);
  });

  it('draws a turned page the way it is shown', async () => {
    const { outputPath } = await run(turned, { dpi: 72 });
    const image = await pixels(outputPath);
    expect(image.info).toMatchObject({ width: 100, height: 200 });
    // Turned 90° clockwise, bottom-left moves to top-left.
    expect(image.at(10, 10)).toEqual(RED);
    expect(image.at(90, 190)).toEqual(WHITE);
  });

  it('sizes the image by the resolution chosen, and records it', async () => {
    for (const [dpi, width, height] of [
      [72, 200, 100],
      [150, 417, 208],
      [300, 833, 417],
    ] as const) {
      const { outputPath } = await run(drawn, { dpi });
      const meta = await sharp(outputPath).metadata();
      expect(meta).toMatchObject({ format: 'png', width, height, density: dpi });
    }
  });

  it('writes JPEG at the quality chosen', async () => {
    const low = await run(drawn, { format: 'jpeg', quality: 10, dpi: 300 });
    const high = await run(drawn, { format: 'jpeg', quality: 95, dpi: 300 });
    expect(low.outputPath.endsWith('.jpg')).toBe(true);
    expect((await sharp(low.outputPath).metadata()).format).toBe('jpeg');
    expect(low.outcome.status).toBe('done');
    expect(high.outcome.status).toBe('done');
    const bytes = (outcome: Outcome) => (outcome.status === 'done' ? outcome.outputBytes : 0);
    expect(bytes(low.outcome)).toBeLessThan(bytes(high.outcome));
    const image = await pixels(high.outputPath);
    const red = image.at(40, 380);
    expect(red.r).toBeGreaterThan(240);
    expect(red.g).toBeLessThan(20);
  });
});

describe('one image or a folder', () => {
  it('writes one page as a single image named after the PDF', async () => {
    const { outcome, outputPath, folder } = await run(drawn);
    expect(outcome.status).toBe('done');
    expect(outcome).not.toHaveProperty('outputPath');
    expect(existsSync(outputPath)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it('writes several pages to a folder named after the PDF, numbered to sort', async () => {
    const { outcome, outputPath, folder, ctx } = await run(twelve, { dpi: 72 });
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail: 'Turned 12 pages into images.',
      outputPath: folder,
    });
    expect(existsSync(outputPath)).toBe(false);
    const names = (await readdir(folder)).sort();
    expect(names).toEqual(Array.from({ length: 12 }, (_, i) => pageImageName(i + 1, 12, 'png')));
    expect(names[0]).toBe('page-01.png');
    expect(names[11]).toBe('page-12.png');
    // Progress moves page by page and ends at 1.
    expect(ctx.values.length).toBeGreaterThanOrEqual(12);
    expect(ctx.values.at(-1)).toBe(1);
  });
});

describe('the page list', () => {
  it('draws only the pages asked for, named by their page number', async () => {
    const { outcome, folder } = await run(twelve, { dpi: 72, pages: '2, 5-6' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Turned 3 of 12 pages into images.' });
    expect((await readdir(folder)).sort()).toEqual(['page-02.png', 'page-05.png', 'page-06.png']);
  });

  it('gives one page as a single image, even from a longer file', async () => {
    const { outcome, outputPath } = await run(twelve, { dpi: 72, pages: 'last' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Turned 1 of 12 pages into an image.',
    });
    expect(existsSync(outputPath)).toBe(true);
  });

  it('says which page the file lacks', async () => {
    const { outcome } = await run(twelve, { dpi: 72, pages: '3, 20' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Turned 1 of 12 pages into an image. There is no page 20.',
      warning: true,
    });
  });

  it('skips a file that has none of the pages', async () => {
    const { outcome, outputPath, folder } = await run(twelve, { pages: '20-30' });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'page-selection',
      detail: 'It has only 12 pages.',
    });
    expectLeftover(outputPath, folder);
  });

  it('is checked before running', () => {
    const valid = (pages: string) =>
      pdfToImagesManifest.validate!({ ...pdfToImagesManifest.defaults, pages });
    expect(valid('')).toBeNull();
    expect(valid('1-3, 5, 8-last')).toBeNull();
    expect(valid('a-b')).toEqual(expect.any(String));
  });
});

describe('locked and limited files', () => {
  it('points a PDF that needs a password to Unlock', async () => {
    const locked = join(dir, 'locked.pdf');
    await protectPdf(drawn, locked, { user: 'open', owner: 'owner' });
    const { outcome, outputPath, folder } = await run(locked);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
    expectLeftover(outputPath, folder);
  });

  it('leaves a PDF that limits printing or copying to Unlock', async () => {
    const limited = join(dir, 'limited.pdf');
    await protectPdf(drawn, limited, { user: '', owner: 'owner', restrict: true });
    const { outcome } = await run(limited);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'restricted',
      detail: 'Printing or copying is limited, and images would not keep that. Unlock it first.',
    });
  });

  it('draws an encrypted PDF that opens freely and limits nothing', async () => {
    const open = join(dir, 'open.pdf');
    await protectPdf(drawn, open, { user: '', owner: 'owner' });
    const { outcome, outputPath } = await run(open, { dpi: 72 });
    expect(outcome.status).toBe('done');
    expect((await pixels(outputPath)).at(10, 90)).toEqual(RED);
  });
});

describe('limits on untrusted files', () => {
  it('draws a page too large for the resolution smaller, and says so', async () => {
    // 30 000 pt wide at 300 DPI would be 125 000 pixels: past what an image holds.
    const wide = join(dir, 'wide.pdf');
    await plainPdf(wide, 1, [30_000, 20]);
    const { outcome, outputPath } = await run(wide, { dpi: 300 });
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail:
        'Turned the page into an image. Page 1 is too large for 300 DPI, so it was drawn at 157 DPI.',
      warning: true,
    });
    const meta = await sharp(outputPath).metadata();
    expect(meta.width).toBe(MAX_IMAGE_SIDE);
    expect(meta.height).toBeLessThan(100);
  });

  it('keeps every page under the pixel cap', async () => {
    // 14 400 pt square (the largest a PDF page should be) at 72 DPI: 207 million pixels.
    const huge = join(dir, 'huge.pdf');
    await plainPdf(huge, 1, [14_400, 14_400]);
    const { outcome, outputPath } = await run(huge, { dpi: 72, format: 'jpeg' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: expect.stringContaining('Page 1 is too large for 72 DPI, so it was drawn at 50 DPI.'),
      warning: true,
    });
    const meta = await sharp(outputPath).metadata();
    expect(meta.width! * meta.height!).toBeLessThanOrEqual(MAX_PAGE_PIXELS);
    expect(meta.width).toBe(10_000);
  }, 60_000);

  it('works out reduced sizes from the caps', () => {
    expect(imageSizeFor(612, 792, 150)).toEqual({
      width: 1275,
      height: 1650,
      dpi: 150,
      reduced: false,
    });
    const capped = imageSizeFor(14_400, 14_400, 300);
    expect(capped.reduced).toBe(true);
    expect(capped.width * capped.height).toBeLessThanOrEqual(MAX_PAGE_PIXELS);
    expect(capped.dpi).toBe(50);
    expect(imageSizeFor(0, Number.NaN, 300)).toMatchObject({ width: 4, height: 4 });
  });

  it('refuses a PDF larger than it opens', async () => {
    const big = join(dir, 'big.pdf');
    await writeFile(big, '%PDF-1.7\n');
    await truncate(big, MAX_INPUT_BYTES + 1024 * 1024);
    try {
      const { outcome, outputPath, folder } = await run(big);
      expect(outcome).toEqual({
        status: 'skipped',
        code: 'too-large',
        detail: 'It is 501 MB. This tool opens PDFs up to 500 MB.',
      });
      expectLeftover(outputPath, folder);
    } finally {
      await rm(big, { force: true });
    }
  });

  it('refuses more pages than it draws at a time, pointing to the page list', async () => {
    const long = join(dir, 'long.pdf');
    await plainPdf(long, MAX_PAGES + 1, [10, 10]);
    const all = await run(long);
    expect(all.outcome).toEqual({
      status: 'skipped',
      code: 'page-selection',
      detail:
        'That is 10,001 pages; at most 10,000 are turned into images at a time. Type fewer pages above.',
    });
    expectLeftover(all.outputPath, all.folder);
    const some = await run(long, { pages: '1-2', dpi: 72 });
    expect(some.outcome).toMatchObject({
      status: 'done',
      detail: 'Turned 2 of 10,001 pages into images.',
    });
  }, 60_000);
});

describe('damaged files', () => {
  it('fails a file that is not really a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'This is plain text, not a PDF.');
    const { outcome, outputPath, folder } = await run(fake);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a PDF.',
    });
    expectLeftover(outputPath, folder);
  });

  it('fails an empty file the same way', async () => {
    const empty = join(dir, 'empty.pdf');
    await writeFile(empty, '');
    expect((await run(empty)).outcome).toMatchObject({ status: 'failed', code: 'read-error' });
  });

  it('keeps working after a damaged file', async () => {
    const { outcome } = await run(drawn, { dpi: 72 });
    expect(outcome.status).toBe('done');
  });
});

describe('cancelling', () => {
  it('leaves nothing behind when cancelled before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const { outcome, outputPath, folder } = await run(
      twelve,
      {},
      testContext({ signal: controller.signal }),
    );
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expectLeftover(outputPath, folder);
  });

  it('leaves nothing behind when cancelled part way through', async () => {
    const controller = new AbortController();
    const ctx = testContext({ signal: controller.signal });
    const record = ctx.progress;
    ctx.progress = (jobId, value) => {
      record(jobId, value);
      if (value > 0.3) controller.abort(); // a few pages are written by now
    };
    const { outcome, outputPath, folder } = await run(twelve, { dpi: 72 }, ctx);
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(ctx.values.some((value) => value > 0.3 && value < 1)).toBe(true);
    expectLeftover(outputPath, folder);
  });
});

describe('the PDFium module', () => {
  it('opens a PDF, reads its pages and frees it', async () => {
    const opened = await openPdf(twelve, { maxBytes: MAX_INPUT_BYTES });
    expect(opened.kind).toBe('ok');
    if (opened.kind !== 'ok') return;
    const { doc } = opened;
    expect(doc.pageCount).toBe(12);
    expect(doc.encrypted).toBe(false);
    expect(doc.canPrintAndCopy).toBe(true);
    expect(doc.pageSize(0)).toEqual({ width: 200, height: 100 });
    expect(doc.pageSize(12)).toBeNull();
    // An odd width checks that padded bitmap rows come out unpadded.
    const raster = doc.renderPage(0, { width: 201, height: 7 });
    expect(raster).toMatchObject({ width: 201, height: 7, channels: 3 });
    expect(raster!.data.length).toBe(201 * 7 * 3);
    expect(raster!.data.every((byte) => byte === 255)).toBe(true);
    expect(doc.renderPage(40, { width: 10, height: 10 })).toBeNull();
    doc.close();
    doc.close();
    expect(() => doc.pageSize(0)).toThrow('The PDF has been closed.');
  });
});

describe('names and pages', () => {
  it('pads page numbers to the length of the page count', () => {
    expect(pageImageName(7, 9, 'png')).toBe('page-7.png');
    expect(pageImageName(7, 120, 'jpeg')).toBe('page-007.jpg');
  });

  it('takes every page for a blank list, and the list otherwise', () => {
    expect(pagesToDraw('', 3)).toEqual({ pages: [1, 2, 3], missing: null });
    expect(pagesToDraw(' 3, 1 ', 3)).toEqual({ pages: [3, 1], missing: null });
    expect(pagesToDraw('x', 3)).toBeNull();
  });
});
