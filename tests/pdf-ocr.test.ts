import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { languageList, OCR_LANGUAGE_NAMES } from '@shared/ocr-languages';
import {
  hasText,
  MAX_OCR_PAGES,
  MAX_OCR_PIXELS,
  ocrRenderSize,
  PdfOcrOptionsSchema,
  pdfOcrManifest,
} from '@shared/tools/pdf-ocr';
import { openPdf, type PdfDocument } from '../src/engine/lib/pdfium';
import { OCR_THREAD_BOOTSTRAP, OcrEngine } from '../src/engine/lib/tesseract';
import { imageDpi, orientedMatrix, parsePng } from '../src/engine/processors/pdf-ocr/image';
import { summary } from '../src/engine/processors/pdf-ocr/pdf';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';
import {
  ENG_DATA,
  fixturePdf,
  mirroredData,
  multiPageTiff,
  overlap,
  PAGE_PT,
  pixelsToPoints,
  scannedImage,
  scannedPixels,
  WORDS,
  type Box,
} from './helpers/ocr';
import { protectPdf } from './helpers/pdf';

// The real processor: pages drawn with PDFium (WebAssembly), read by
// Tesseract (WebAssembly) with the English data that ships with the app, and
// written with pdf-lib. Fixtures are pages of large words drawn as pixels, so
// where each word's ink is is known exactly; the text a PDF reader finds in
// the output is checked against it.

const ENGLISH = { tessdata: { eng: ENG_DATA } };
const GERMAN = mirroredData('deu');
const ORIENTATION = mirroredData('osd');
const PREPARE =
  'prepare it with: node scripts/build-addon-mirror.mjs --addon=tessdata --files=deu,osd';

let dir: string;
let mixed: string; // upright, turned a quarter, cropped, and a page of real text
let mixedLayouts: Awaited<ReturnType<typeof fixturePdf>>;
let serial = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pdf-ocr-'));
  mixed = join(dir, 'mixed.pdf');
  mixedLayouts = await fixturePdf(mixed, [
    { kind: 'scan' },
    { kind: 'scan', placement: 'rotate-90' },
    { kind: 'scan', placement: 'crop' },
    { kind: 'text' },
  ]);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function task(inputPath: string, languages = ['eng'], ext = '.pdf'): SingleTask {
  serial += 1;
  return {
    kind: 'single',
    taskId: `t${serial}`,
    jobId: `j${serial}`,
    toolId: 'pdf-ocr',
    inputPath,
    outputPath: join(dir, `out-${serial}${ext}`),
    options: { languages },
  };
}

async function run(
  input: string,
  options: { languages?: string[]; data?: Record<string, string>; ctx?: TestContext } = {},
): Promise<{ outcome: Outcome; output: string; ctx: TestContext }> {
  const t = task(input, options.languages);
  const ctx = options.ctx ?? testContext({ data: { tessdata: options.data ?? ENGLISH.tessdata } });
  const outcome = await runTask(t, ctx);
  return { outcome, output: t.outputPath, ctx };
}

async function opened(path: string): Promise<PdfDocument> {
  const result = await openPdf(path, { maxBytes: 1e9 });
  if (result.kind !== 'ok') throw new Error(`Could not open ${path}: ${result.kind}`);
  return result.doc;
}

/** The box around every rectangle PDFium gives for one match. */
function around(rects: readonly Box[]): Box {
  return {
    left: Math.min(...rects.map((r) => r.left)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.min(...rects.map((r) => r.bottom)),
    top: Math.max(...rects.map((r) => r.top)),
  };
}

/** Every word is found by a PDF reader, and where it says the word is, is where its ink is. */
function expectWordsOver(doc: PdfDocument, page: number, boxes: Map<string, Box>): void {
  for (const [word, ink] of boxes) {
    const matches = doc.findText(page, word);
    expect(matches?.length ?? 0, `${word} on page ${page + 1}`).toBeGreaterThan(0);
    const found = around(matches![0]!);
    // Most of the box a reader highlights lies on the ink, and covers most of it.
    expect(overlap(found, ink), `${word}: highlight over its ink`).toBeGreaterThan(0.6);
    expect(overlap(ink, found), `${word}: ink under its highlight`).toBeGreaterThan(0.6);
  }
}

function render(doc: PdfDocument, page: number): Buffer {
  const raster = doc.renderPage(page, { width: 400, height: 300 });
  if (!raster) throw new Error(`Page ${page + 1} did not render.`);
  return Buffer.from(raster.data);
}

describe('adding text to a scanned PDF', () => {
  let result: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => {
    result = await run(mixed);
  }, 60_000);

  it('reads every page without text, and says what it did', () => {
    expect(result.outcome).toMatchObject({
      status: 'done',
      detail: 'Added text to 3 of 4 pages; 1 already had text.',
    });
    // Progress moves forward page by page, and ends at 1.
    const values = result.ctx.values;
    expect(values.at(-1)).toBe(1);
    expect(values.every((value, index) => index === 0 || value >= values[index - 1]!)).toBe(true);
    expect(new Set(values.map((value) => value.toFixed(2))).size).toBeGreaterThan(6);
  });

  it('puts each word where it is on an upright page, a turned page and a cropped page', async () => {
    const doc = await opened(result.output);
    try {
      // 0: upright. 1: /Rotate 90, the image drawn turned. 2: a crop box at (100, 150).
      for (const layout of mixedLayouts) expectWordsOver(doc, layout.page, layout.boxes);
    } finally {
      doc.close();
    }
  });

  it('leaves the original exactly as it was, and adds little to it', async () => {
    const before = await readFile(mixed);
    const after = await readFile(result.output);
    // The text is appended as an update: every original byte is still there, in place.
    expect(after.subarray(0, before.length).equals(before)).toBe(true);
    expect(after.length - before.length).toBeLessThan(60_000);

    // And the pages look exactly the same: the text is invisible.
    const [original, searchable] = [await opened(mixed), await opened(result.output)];
    try {
      expect(searchable.pageCount).toBe(original.pageCount);
      for (let page = 0; page < original.pageCount; page += 1) {
        expect(render(searchable, page).equals(render(original, page)), `page ${page + 1}`).toBe(
          true,
        );
      }
      // The page that had text keeps it, and only it.
      expect(searchable.pageText(3)).toBe(original.pageText(3));
    } finally {
      original.close();
      searchable.close();
    }
  });
});

describe('pages and files that already have text', () => {
  it('skips a PDF whose every page has text', async () => {
    const input = join(dir, 'typed.pdf');
    await fixturePdf(input, [{ kind: 'text' }, { kind: 'text' }]);
    const { outcome, output } = await run(input);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'already-searchable',
      detail: 'Already searchable: every page has text.',
    });
    expect(existsSync(output)).toBe(false);
  });

  it('counts a page with only a word or two on it as having no text', () => {
    expect(hasText('')).toBe(false);
    expect(hasText('  Page 3 \n')).toBe(false);
    expect(hasText('This page already has plenty of real text in it.')).toBe(true);
  });

  it('says what happened to every page', () => {
    expect(summary(1, 1, 0, 0)).toBe('Added text to the page.');
    expect(summary(10, 10, 0, 0)).toBe('Added text to all 10 pages.');
    expect(summary(10, 8, 2, 0)).toBe('Added text to 8 of 10 pages; 2 already had text.');
    expect(summary(10, 7, 2, 1)).toBe(
      'Added text to 7 of 10 pages; 2 already had text, and no text was found on 1.',
    );
    expect(summary(3, 2, 0, 1)).toBe('Added text to 2 of 3 pages; no text was found on 1.');
  });
});

describe('images', () => {
  it('makes a page of the image’s real size, with the text over the words', async () => {
    const scan = await scannedImage(PAGE_PT.width, PAGE_PT.height);
    const input = join(dir, 'scan.png');
    await writeFile(input, scan.png);
    const { outcome, output } = await run(input);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Added text to the image.' });
    const doc = await opened(output);
    try {
      expect(doc.pageCount).toBe(1);
      const size = doc.pageSize(0)!;
      expect(size.width).toBeCloseTo(PAGE_PT.width, 1);
      expect(size.height).toBeCloseTo(PAGE_PT.height, 1);
      const boxes = new Map(
        [...scan.boxes].map(([word, box]) => [word, pixelsToPoints(box, PAGE_PT.height)]),
      );
      expectWordsOver(doc, 0, boxes);
    } finally {
      doc.close();
    }
  });

  it('puts a JPEG in unchanged, turned upright by its EXIF orientation', async () => {
    const scan = await scannedImage(PAGE_PT.width, PAGE_PT.height);
    // Stored a quarter turn anticlockwise; orientation 6 says to show it a quarter turn clockwise.
    const jpeg = await sharp(scan.png)
      .rotate(270)
      .jpeg({ quality: 90 })
      .withMetadata({ orientation: 6, density: 300 })
      .toBuffer();
    expect((await sharp(jpeg).metadata()).orientation).toBe(6);
    const input = join(dir, 'turned.jpg');
    await writeFile(input, jpeg);

    const { outcome, output } = await run(input);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Added text to the image.' });
    expect((await readFile(output)).includes(jpeg)).toBe(true);
    const doc = await opened(output);
    try {
      const size = doc.pageSize(0)!;
      expect(size.width).toBeCloseTo(PAGE_PT.width, 1);
      expect(size.height).toBeCloseTo(PAGE_PT.height, 1);
      const boxes = new Map(
        [...scan.boxes].map(([word, box]) => [word, pixelsToPoints(box, PAGE_PT.height)]),
      );
      expectWordsOver(doc, 0, boxes);
      // Shown upright: the top of the page looks like the top of the scan.
      const raster = doc.renderPage(0, { width: 432, height: 288 })!;
      const upright = await sharp(scan.png)
        .resize(432, 288)
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer();
      let differ = 0;
      for (let i = 0; i < upright.length; i += 3) {
        if (Math.abs(upright[i]! - raster.data[i]!) > 96) differ += 1;
      }
      expect(differ / (upright.length / 3)).toBeLessThan(0.02);
    } finally {
      doc.close();
    }
  });

  it('turns every page of a TIFF into a page of the PDF', async () => {
    const second = ['MOUNTAIN', 'DOLPHIN', 'CALENDAR', 'HOSPITAL'];
    const pages = [
      await scannedPixels(PAGE_PT.width, PAGE_PT.height, WORDS),
      await scannedPixels(PAGE_PT.width, PAGE_PT.height, second),
    ];
    const input = join(dir, 'two-pages.tif');
    await writeFile(input, multiPageTiff(pages));
    expect((await sharp(input).metadata()).pages).toBe(2);

    const { outcome, output } = await run(input);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Added text to all 2 pages.' });
    const doc = await opened(output);
    try {
      expect(doc.pageCount).toBe(2);
      for (const [index, page] of pages.entries()) {
        const boxes = new Map(
          [...page.boxes].map(([word, box]) => [word, pixelsToPoints(box, PAGE_PT.height)]),
        );
        expectWordsOver(doc, index, boxes);
      }
      expect(doc.findText(0, 'DOLPHIN')).toEqual([]);
    } finally {
      doc.close();
    }
  });

  it('still makes the PDF when no text is found, and says so', async () => {
    const input = join(dir, 'blank.png');
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(input);
    const { outcome, output } = await run(input);
    expect(outcome).toMatchObject({
      status: 'done',
      warning: true,
      detail: 'No text was found, so the PDF holds only the image.',
    });
    expect(existsSync(output)).toBe(true);
  });

  it('works out a page size from the resolution, or from A4 when there is none to believe', () => {
    expect(imageDpi(300, 2480, 3508)).toBe(300);
    // 72 DPI (a camera's or a screen's default) is not believed: a page as tall as A4.
    expect(imageDpi(72, 2480, 3508)).toBeCloseTo(3508 / 11.69, 6);
    expect(imageDpi(undefined, 4000, 3000)).toBeCloseTo(4000 / 11.69, 6);
    // A tiny image is not shrunk below 72 DPI.
    expect(imageDpi(undefined, 300, 200)).toBe(72);
  });

  it('places a JPEG upright for every EXIF orientation', () => {
    const [w, h] = [200, 100];
    // Where each stored corner is drawn: unit square corner (x, y) → page.
    const apply = (m: number[], x: number, y: number): [number, number] => [
      m[0]! * x + m[2]! * y + m[4]!,
      m[1]! * x + m[3]! * y + m[5]!,
    ];
    for (let orientation = 1; orientation <= 8; orientation += 1) {
      const m = orientedMatrix(orientation, w, h);
      const corners = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)]
        .map(([x, y]) => `${Math.round(x)},${Math.round(y)}`)
        .sort();
      // Whatever the turn or flip, the image covers the page exactly.
      expect(corners, `orientation ${orientation}`).toEqual(['0,0', '0,100', '200,0', '200,100']);
    }
    // 1 is as stored; 6 turns the stored top-left corner to the shown top-right.
    expect(orientedMatrix(1, w, h)).toEqual([200, 0, 0, 100, 0, 0]);
    expect(apply(orientedMatrix(6, w, h), 0, 1)).toEqual([200, 100]);
  });

  it('passes a PNG’s compressed pixels through only when PDF can read them as they are', async () => {
    const grey = await sharp({
      create: { width: 3, height: 2, channels: 3, background: '#808080' },
    })
      .toColourspace('b-w')
      .png()
      .toBuffer();
    expect(parsePng(grey)).toMatchObject({ width: 3, height: 2, bitDepth: 8, colorType: 0 });
    const alpha = await sharp({
      create: { width: 3, height: 2, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    expect(parsePng(alpha)).toBeNull();
    expect(parsePng(Buffer.from('not a png'))).toBeNull();
  });
});

describe('protected and damaged files', () => {
  it('asks for a PDF with a password to be unlocked first', async () => {
    const plain = join(dir, 'to-lock.pdf');
    await fixturePdf(plain, [{ kind: 'scan' }]);
    const locked = join(dir, 'locked.pdf');
    await protectPdf(plain, locked, { user: 'secret', owner: 'owner' });
    const { outcome } = await run(locked);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
  });

  it('asks for a PDF protected against changes to be unlocked first', async () => {
    const plain = join(dir, 'to-restrict.pdf');
    await fixturePdf(plain, [{ kind: 'scan' }]);
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(plain, restricted, { user: '', owner: 'owner', restrict: true });
    const { outcome } = await run(restricted);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'restricted',
      detail: 'Is protected against changes. Unlock it first.',
    });
  });

  it('fails a damaged image with a plain message', async () => {
    const input = join(dir, 'damaged.png');
    const png = (await scannedImage(PAGE_PT.width, PAGE_PT.height)).png;
    await writeFile(input, png.subarray(0, png.length >> 1));
    const { outcome, output } = await run(input);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'unsupported',
      detail: 'Not a supported image, or the file is damaged.',
    });
    expect(existsSync(output)).toBe(false);
  });

  it('fails only the damaged file', async () => {
    const broken = join(dir, 'broken.pdf');
    await writeFile(broken, '%PDF-1.7\nthis is not a PDF at all\n');
    const { outcome } = await run(broken);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a PDF.',
    });
    // The next file is read as if nothing had happened.
    const scan = join(dir, 'after-broken.png');
    await writeFile(scan, (await scannedImage(PAGE_PT.width, PAGE_PT.height)).png);
    expect((await run(scan)).outcome).toMatchObject({ status: 'done' });
  });
});

describe('limits', () => {
  it('refuses a PDF with more pages than it reads at a time', async () => {
    const doc = await PDFDocument.create();
    for (let n = 0; n <= MAX_OCR_PAGES; n += 1) doc.addPage([100, 100]);
    const input = join(dir, 'many-pages.pdf');
    await writeFile(input, await doc.save());
    const { outcome } = await run(input);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'too-large',
      detail: 'It has 2,001 pages. This tool reads up to 2,000 pages at a time.',
    });
  }, 60_000);

  it('refuses a PDF larger than it reads', async () => {
    const input = join(dir, 'huge.pdf');
    await fixturePdf(input, [{ kind: 'scan' }]);
    await truncate(input, 301 * 1024 * 1024);
    const { outcome } = await run(input);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'too-large' });
    expect((outcome as { detail: string }).detail).toMatch(
      /^It is 301 MB\. This tool reads PDFs up to 300 MB\.$/,
    );
    await rm(input, { force: true });
  });

  it('refuses an image with more pixels than it reads, before decoding it', async () => {
    // A PNG header for 20,000 × 20,000 pixels, with no pixels behind it.
    const chunk = (type: string, data: Buffer): Buffer => {
      const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body));
      return Buffer.concat([length, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(20_000, 0);
    ihdr.writeUInt32BE(20_000, 4);
    ihdr.set([8, 0, 0, 0, 0], 8);
    const input = join(dir, 'enormous.png');
    await writeFile(
      input,
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(Buffer.alloc(64))),
        chunk('IEND', Buffer.alloc(0)),
      ]),
    );
    const { outcome } = await run(input);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'too-large',
      detail: 'It is 400 megapixels. This tool reads images up to 250 megapixels.',
    });
  });

  it('reads a page at 300 DPI, but never with more than 40 million pixels', () => {
    expect(ocrRenderSize(612, 792)).toEqual({ width: 2550, height: 3300, dpi: 300 });
    // A page with a UserUnit of 2 is twice the size it says in points: twice the pixels, still 300 DPI.
    expect(ocrRenderSize(612, 792, 2)).toEqual({ width: 5100, height: 6600, dpi: 300 });
    const poster = ocrRenderSize(72 * 60, 72 * 40);
    expect(poster.width * poster.height).toBeLessThanOrEqual(MAX_OCR_PIXELS);
    expect(poster.dpi).toBeLessThan(300);
    expect(poster.width / poster.height).toBeCloseTo(1.5, 2);
  });
});

describe('languages', () => {
  it('takes one to four languages, each once', () => {
    expect(PdfOcrOptionsSchema.safeParse(pdfOcrManifest.defaults).success).toBe(true);
    expect(PdfOcrOptionsSchema.safeParse({ languages: ['eng', 'chi_sim_vert'] }).success).toBe(
      true,
    );
    for (const bad of [
      { languages: [] },
      { languages: ['eng', 'eng'] },
      { languages: ['eng', 'deu', 'fra', 'spa', 'ita'] },
      { languages: ['../eng'] },
      { languages: ['eng'], extra: true },
    ]) {
      expect(PdfOcrOptionsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(languageList(['eng', 'deu', 'fra'])).toBe('English, German and French');
    expect(Object.keys(OCR_LANGUAGE_NAMES)).toHaveLength(123);
  });

  it('says plainly when a chosen language is no longer installed', async () => {
    const input = join(dir, 'needs-german.png');
    await writeFile(input, (await scannedImage(PAGE_PT.width, PAGE_PT.height)).png);
    const { outcome, output } = await run(input, { languages: ['eng', 'deu'] });
    expect(outcome).toEqual({
      status: 'failed',
      code: 'addon-missing',
      detail:
        'German is no longer installed. Add it again on the Add-Ons page, or choose other languages.',
    });
    expect(existsSync(output)).toBe(false);
    const both = await run(input, { languages: ['fra', 'deu'] });
    expect(both.outcome).toMatchObject({
      detail:
        'French and German are no longer installed. Add them again on the Add-Ons page, or choose other languages.',
    });
  });

  it.skipIf(!GERMAN)(
    `reads a second language (German; needs deu.traineddata: ${PREPARE})`,
    async () => {
      const words = ['BRÜCKE', 'KÖNIGIN', 'MÄDCHEN', 'ÜBUNG'];
      const input = join(dir, 'german.png');
      const scan = await scannedImage(PAGE_PT.width, PAGE_PT.height, words);
      await writeFile(input, scan.png);
      // English alone reads the letters but not the umlauts.
      const english = await run(input);
      const plain = await opened(english.output);
      try {
        expect(plain.pageText(0)).toContain('BRUCKE');
        expect(plain.findText(0, 'BRÜCKE')).toEqual([]);
      } finally {
        plain.close();
      }
      // German as the main language, English beside it.
      const { outcome, output } = await run(input, {
        languages: ['deu', 'eng'],
        data: { eng: ENG_DATA, deu: GERMAN! },
      });
      expect(outcome).toMatchObject({ status: 'done' });
      const doc = await opened(output);
      try {
        expectWordsOver(
          doc,
          0,
          new Map(
            [...scan.boxes].map(([word, box]) => [word, pixelsToPoints(box, PAGE_PT.height)]),
          ),
        );
      } finally {
        doc.close();
      }
    },
  );

  it.skipIf(!ORIENTATION)(
    `turns a page scanned the wrong way up when the orientation data is installed (needs osd.traineddata: ${PREPARE})`,
    async () => {
      const input = join(dir, 'upside-down.pdf');
      const layouts = await fixturePdf(input, [{ kind: 'scan', placement: 'upside-down' }]);
      const { outcome, output } = await run(input, {
        data: { eng: ENG_DATA, osd: ORIENTATION! },
      });
      expect(outcome).toMatchObject({ status: 'done', detail: 'Added text to the page.' });
      const doc = await opened(output);
      try {
        expectWordsOver(doc, 0, layouts[0]!.boxes);
      } finally {
        doc.close();
      }
    },
    60_000,
  );
});

describe('cancelling', () => {
  it('stops at once, and leaves nothing behind', async () => {
    const input = join(dir, 'long.pdf');
    await fixturePdf(
      input,
      Array.from({ length: 8 }, () => ({ kind: 'scan' as const })),
    );
    const controller = new AbortController();
    const ctx = testContext({ signal: controller.signal, data: ENGLISH });
    let abortedAt = 0;
    const record = ctx.progress;
    ctx.progress = (jobId, value) => {
      record(jobId, value);
      // Part-way through the second page.
      if (abortedAt === 0 && value > 0.2) {
        abortedAt = Date.now();
        controller.abort();
      }
    };
    const t = task(input);
    const outcome = await runTask(t, ctx);
    const stoppedAfter = Date.now() - abortedAt;
    expect(abortedAt).toBeGreaterThan(0);
    expect(outcome).toEqual({ status: 'failed', code: 'cancelled', detail: 'Cancelled' });
    expect(stoppedAfter).toBeLessThan(1500);
    expect((await readdir(dir)).filter((name) => name.startsWith(`out-${serial}`))).toEqual([]);
  }, 60_000);
});

describe('no network', () => {
  /** Makes every way out of this thread throw, and counts the attempts. */
  function blockNetwork(): { attempts: string[]; restore(): void } {
    const require = createRequire(import.meta.url);
    const attempts: string[] = [];
    const saved: [Record<string, unknown>, string, unknown][] = [];
    const block = (owner: Record<string, unknown>, key: string, label: string): void => {
      saved.push([owner, key, owner[key]]);
      owner[key] = () => {
        attempts.push(label);
        throw new Error(`Network use is blocked (${label}).`);
      };
    };
    block(globalThis as unknown as Record<string, unknown>, 'fetch', 'fetch');
    for (const name of ['node:http', 'node:https']) {
      const module = require(name) as Record<string, unknown>;
      block(module, 'request', `${name} request`);
      block(module, 'get', `${name} get`);
    }
    const net = require('node:net') as Record<string, unknown> & {
      Socket: { prototype: Record<string, unknown> };
    };
    block(net, 'connect', 'net.connect');
    block(net, 'createConnection', 'net.createConnection');
    block(net.Socket.prototype, 'connect', 'net.Socket connect');
    block(require('node:tls') as Record<string, unknown>, 'connect', 'tls.connect');
    block(require('node:dgram') as Record<string, unknown>, 'createSocket', 'dgram.createSocket');
    return {
      attempts,
      restore: () => {
        for (const [owner, key, value] of saved.reverse()) owner[key] = value;
      },
    };
  }

  it('makes a PDF and an image searchable with every way out blocked', async () => {
    const png = join(dir, 'offline.png');
    await writeFile(png, (await scannedImage(PAGE_PT.width, PAGE_PT.height)).png);
    const pdf = join(dir, 'offline.pdf');
    await fixturePdf(pdf, [{ kind: 'scan' }, { kind: 'scan', placement: 'crop' }]);

    const network = blockNetwork();
    try {
      expect((await run(pdf)).outcome).toMatchObject({ status: 'done' });
      expect((await run(png)).outcome).toMatchObject({ status: 'done' });
    } finally {
      network.restore();
    }
    expect(network.attempts).toEqual([]);
  }, 60_000);

  it('never reaches for the network inside the reading thread', async () => {
    const engine = await OcrEngine.start(
      { languages: ['eng'], files: { eng: ENG_DATA }, orientation: false },
      new AbortController().signal,
    );
    try {
      const scan = await scannedPixels(PAGE_PT.width, PAGE_PT.height, WORDS);
      const page = await engine.read(scan, 300);
      expect(page.text).toContain('WAREHOUSE');
      expect(await engine.blockedAttempts()).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  it('blocks every way out inside the reading thread (a stand-in engine that tries them all)', async () => {
    // The same thread start-up, with a stand-in for Tesseract that tries to go online.
    const standIn = join(dir, 'stand-in-worker.cjs');
    await writeFile(
      standIn,
      `let adapter;
const attempt = (go) => { try { go(); } catch {} };
module.exports = {
  setAdapter(value) { adapter = value; },
  dispatchHandlers(packet, send) {
    attempt(() => fetch('https://example.com/'));
    attempt(() => require('node:https').get('https://example.com/'));
    attempt(() => require('node:http').request('http://example.com/'));
    attempt(() => require('node:net').connect(80, 'example.com'));
    attempt(() => new (require('node:net').Socket)().connect(80, 'example.com'));
    attempt(() => require('node:tls').connect(443, 'example.com'));
    attempt(() => require('node:http2').connect('https://example.com'));
    attempt(() => require('node:dgram').createSocket('udp4'));
    attempt(() => adapter.fetch('https://example.com/eng.traineddata'));
    adapter.readCache('lang:/../../secret.traineddata').then(
      () => send({ jobId: packet.jobId, status: 'resolve', data: 'read it' }),
      (error) => send({ jobId: packet.jobId, status: 'resolve', data: error.message }),
    );
  },
};
`,
    );
    const core = join(dir, 'stand-in-core.cjs');
    await writeFile(core, 'module.exports = {};\n');
    const worker = new Worker(OCR_THREAD_BOOTSTRAP, {
      eval: true,
      workerData: { workerScript: standIn, core, files: { eng: ENG_DATA } },
    });
    try {
      const next = (): Promise<{ data?: unknown; blocked?: string[] }> =>
        new Promise((resolve) => worker.once('message', resolve));
      worker.postMessage({ workerId: 'w', jobId: 'j1', action: 'recognize', payload: {} });
      expect((await next()).data).toBe(
        'Not a language file of this task: lang:/../../secret.traineddata',
      );
      worker.postMessage({ action: 'blocked' });
      expect((await next()).blocked).toEqual([
        'fetch',
        'node:https get',
        'node:http request',
        'net.connect',
        'net.Socket connect',
        'tls.connect',
        'http2.connect',
        'dgram.createSocket',
        'adapter fetch',
      ]);
    } finally {
      await worker.terminate();
    }
  });
});

/** CRC-32 of PNG chunks. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
