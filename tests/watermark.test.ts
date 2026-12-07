import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  degrees,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFStream,
  StandardFonts,
} from '@cantoo/pdf-lib';
import { parse as parseFont } from 'opentype.js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import {
  MAX_WATERMARK_TEXT,
  normalizeWatermarkText,
  undrawableCharacters,
  WATERMARK_DEFAULTS,
  WATERMARK_POSITIONS,
  WATERMARK_SIZES,
  watermarkManifest,
  watermarkTextProblem,
  type WatermarkOptions,
} from '@shared/tools/watermark';
import { WATERMARK_CHARSET } from '@shared/tools/watermark-charset';
import { watermarkSvg } from '../src/engine/processors/watermark/art';
import { layoutWatermark, type Matrix, type Size } from '../src/engine/processors/watermark/layout';
import { outlineText } from '../src/engine/processors/watermark/outline';
import { pageSizes } from '../src/engine/processors/watermark/page-sizes';
import { watermarkPreview } from '../src/engine/processors/watermark/preview';
import { Args } from '../src/main/ipc/schemas';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import {
  isEncrypted,
  makePdf,
  pageCount,
  protectPdf,
  qpdf,
  qpdfPath,
  signedPdf,
} from './helpers/pdf';

// The real watermark processor on real (generated) PDFs and pictures, the
// copies then read back by pdf-lib, qpdf and sharp.

const FONT = join(process.cwd(), 'resources', 'fonts', 'NotoSans-Bold.ttf');
const LINE_BREAK = String.fromCharCode(10);
const LINE_SEPARATOR = String.fromCharCode(0x2028);

let dir: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-watermark-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const options = (patch: Partial<WatermarkOptions> = {}): WatermarkOptions => ({
  ...WATERMARK_DEFAULTS,
  text: 'CONFIDENTIAL',
  ...patch,
});

async function watermark(
  inputPath: string,
  patch: Partial<WatermarkOptions> = {},
  extra: { signal?: AbortSignal; outputExt?: string } = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const ext = extra.outputExt ?? inputPath.slice(inputPath.lastIndexOf('.'));
  const outputPath = join(dir, 'output', `${count}${ext}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'watermark',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: options(patch),
  };
  return { outcome: await runTask(task, testContext({ signal: extra.signal })), outputPath };
}

// ---------------------------------------------------------------------------
// The text

describe('the text', () => {
  it('lists exactly the characters the bundled font can draw', async () => {
    const buffer = await readFile(FONT);
    const font = parseFont(
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length),
    );
    const inFont = Object.keys(font.tables.cmap.glyphIndexMap)
      .map(Number)
      .filter((cp) => cp >= 0x20 && !(cp >= 0x7f && cp <= 0x9f))
      .sort((a, b) => a - b);
    const listed: number[] = [];
    for (const [from, to] of WATERMARK_CHARSET)
      for (let cp = from; cp <= to; cp += 1) listed.push(cp);
    expect(listed).toEqual(inFont);
  });

  it('is drawn on one line, without spaces at either end', () => {
    const typed = ` Draft${LINE_BREAK}copy\t\tonly${LINE_SEPARATOR} `;
    expect(normalizeWatermarkText(typed)).toBe('Draft copy only');
    // Composed accents: e + combining acute is é.
    expect(
      normalizeWatermarkText(`Re${String.fromCharCode(0x301)}sume${String.fromCharCode(0x301)}`),
    ).toBe('Résumé');
  });

  it('says what is wrong with text it cannot draw', () => {
    expect(watermarkTextProblem('')).toBe('Type the text of the watermark.');
    expect(watermarkTextProblem('   ')).toBe('Type the text of the watermark.');
    expect(watermarkTextProblem('x'.repeat(MAX_WATERMARK_TEXT))).toBeNull();
    expect(watermarkTextProblem('x'.repeat(MAX_WATERMARK_TEXT + 1))).toMatch(/at most 100/);
    // Characters, not UTF-16 units: an emoji-free 100 of Cyrillic is fine.
    expect(watermarkTextProblem('Ж'.repeat(MAX_WATERMARK_TEXT))).toBeNull();
    expect(watermarkTextProblem('Привет, Ωμέγα, zażółć, ₹ € £')).toBeNull();

    const chinese = watermarkTextProblem('机密 文件');
    expect(chinese).toMatch(/^The watermark cannot show 机 密 文 件\. It can use letters/);
    expect(undrawableCharacters('ok 😀 ok')).toEqual(['😀']);
    expect(watermarkTextProblem('一二三四五六七')).toMatch(
      /cannot show 一 二 三 四 五 and others\./,
    );
  });

  it('is checked before a job starts', () => {
    expect(watermarkManifest.validate?.(options({ text: '' }))).toBe(
      'Type the text of the watermark.',
    );
    expect(watermarkManifest.validate?.(options())).toBeNull();
  });

  it('keeps the format of a picture, except where it cannot be written', () => {
    expect(watermarkManifest.outputExt('.pdf', options())).toBe('.pdf');
    expect(watermarkManifest.outputExt('.png', options())).toBe('.png');
    expect(watermarkManifest.outputExt('.jpeg', options())).toBe('.jpeg');
    expect(watermarkManifest.outputExt('.heic', options())).toBe('.jpg');
    expect(watermarkManifest.outputExt('.svg', options())).toBe('.png');
  });

  it('becomes an outline centred on the origin', () => {
    const outline = outlineText('CONFIDENTIAL');
    expect(outline.width).toBeGreaterThan(5);
    expect(outline.height).toBeGreaterThan(0.5);
    expect(outline.height).toBeLessThan(1);
    const xs = outline.segments.flatMap((s) => (s.op === 'Z' ? [] : [s.to[0]]));
    const ys = outline.segments.flatMap((s) => (s.op === 'Z' ? [] : [s.to[1]]));
    expect(Math.min(...xs) + Math.max(...xs)).toBeCloseTo(0, 0);
    expect(Math.min(...ys) + Math.max(...ys)).toBeCloseTo(0, 0);
    expect(outlineText(' ').width).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Where it goes

/** The corners of the ink's box once placed on the page. */
function corners(matrix: Matrix, ink: Size): Array<[number, number]> {
  const [a, b, c, d, e, f] = matrix;
  const w = ink.width / 2;
  const h = ink.height / 2;
  return [
    [-w, -h],
    [w, -h],
    [w, h],
    [-w, h],
  ].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f]);
}

describe('the layout', () => {
  const pages: Size[] = [
    { width: 595, height: 842 },
    { width: 842, height: 595 },
    { width: 100, height: 2000 },
    { width: 4000, height: 300 },
    { width: 16, height: 16 },
  ];
  const inks = [
    outlineText('CONFIDENTIAL'),
    outlineText('x'.repeat(MAX_WATERMARK_TEXT)),
    outlineText('I'),
  ];

  it.each(pages)('keeps a single line inside a $width×$height page', (page) => {
    for (const ink of inks) {
      for (const position of ['diagonal', 'across', 'top', 'bottom'] as const) {
        for (const size of WATERMARK_SIZES) {
          const placements = layoutWatermark(page, ink, position, size);
          expect(placements).toHaveLength(1);
          for (const [x, y] of corners(placements[0]!, ink)) {
            expect(x).toBeGreaterThanOrEqual(-1e-6);
            expect(x).toBeLessThanOrEqual(page.width + 1e-6);
            expect(y).toBeGreaterThanOrEqual(-1e-6);
            expect(y).toBeLessThanOrEqual(page.height + 1e-6);
          }
        }
      }
    }
  });

  it('runs a diagonal line from corner to corner, and an across line level', () => {
    const page = { width: 600, height: 800 };
    const ink = inks[0]!;
    const [a, b] = layoutWatermark(page, ink, 'diagonal', 'medium')[0]!;
    // Rising from bottom left to top right: y goes down the page as x grows.
    expect(Math.atan2(-b, a)).toBeCloseTo(Math.atan2(800, 600), 6);
    const across = layoutWatermark(page, ink, 'across', 'medium')[0]!;
    expect(across[1]).toBeCloseTo(0, 9);
    expect(across[4]).toBeCloseTo(300, 6);
    expect(across[5]).toBeCloseTo(400, 6);
  });

  it('grows with the size chosen, and scales with the page', () => {
    const ink = inks[0]!;
    const scale = (page: Size, size: (typeof WATERMARK_SIZES)[number]) =>
      Math.hypot(...layoutWatermark(page, ink, 'across', size)[0]!.slice(0, 2));
    const a4 = { width: 595, height: 842 };
    expect(scale(a4, 'small')).toBeLessThan(scale(a4, 'medium'));
    expect(scale(a4, 'medium')).toBeLessThan(scale(a4, 'large'));
    expect(scale({ width: 1190, height: 1684 }, 'medium')).toBeCloseTo(2 * scale(a4, 'medium'), 6);
  });

  it('puts top and bottom lines near their edge', () => {
    const page = { width: 595, height: 842 };
    const ink = inks[0]!;
    const top = corners(layoutWatermark(page, ink, 'top', 'medium')[0]!, ink);
    const bottom = corners(layoutWatermark(page, ink, 'bottom', 'medium')[0]!, ink);
    expect(Math.max(...top.map(([, y]) => y))).toBeLessThan(0.1 * page.height);
    expect(Math.min(...bottom.map(([, y]) => y))).toBeGreaterThan(0.9 * page.height);
  });

  it.each(pages)('covers a $width×$height page when repeated, every copy on it', (page) => {
    for (const ink of inks) {
      for (const size of WATERMARK_SIZES) {
        const placements = layoutWatermark(page, ink, 'repeated', size);
        expect(placements.length).toBeGreaterThan(1);
        for (const placement of placements) {
          const box = corners(placement, ink);
          expect(Math.max(...box.map(([x]) => x))).toBeGreaterThan(0);
          expect(Math.min(...box.map(([x]) => x))).toBeLessThan(page.width);
          expect(Math.max(...box.map(([, y]) => y))).toBeGreaterThan(0);
          expect(Math.min(...box.map(([, y]) => y))).toBeLessThan(page.height);
        }
      }
    }
    // The middle of the page is near one of them.
    const ink = inks[0]!;
    const placements = layoutWatermark(page, ink, 'repeated', 'medium');
    const nearest = Math.min(
      ...placements.map(([, , , , x, y]) => Math.hypot(x - page.width / 2, y - page.height / 2)),
    );
    expect(nearest).toBeLessThan(Math.hypot(page.width, page.height) / 4);
  });

  it('places nothing on an empty page or for empty text', () => {
    expect(layoutWatermark({ width: 0, height: 100 }, inks[0]!, 'diagonal', 'medium')).toEqual([]);
    expect(
      layoutWatermark({ width: 100, height: 100 }, outlineText(' '), 'repeated', 'large'),
    ).toEqual([]);
  });

  it('draws each placement once in the picture overlay', () => {
    const page = { width: 640, height: 480 };
    const outline = outlineText('Draft');
    for (const position of WATERMARK_POSITIONS) {
      const svg = watermarkSvg(page, outline, options({ position }));
      const uses = svg.match(/<use /g)?.length ?? 0;
      expect(uses).toBe(layoutWatermark(page, outline, position, 'medium').length);
      expect(svg).toContain('fill="rgb(128,128,128)" fill-opacity="0.3"');
    }
  });
});

// ---------------------------------------------------------------------------
// PDFs

/** Pages that differ in size, box and rotation. */
async function mixedPdf(path: string): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const label = (page: ReturnType<typeof doc.addPage>, text: string) =>
    page.drawText(text, { x: 40, y: page.getHeight() - 60, size: 24, font });

  label(doc.addPage([595, 842]), 'Page 1: A4 portrait');
  label(doc.addPage([842, 595]), 'Page 2: A4 landscape');
  const turned = doc.addPage([595, 842]);
  label(turned, 'Page 3: portrait, turned 90');
  turned.setRotation(degrees(90));
  const cropped = doc.addPage([612, 792]);
  label(cropped, 'Page 4: Letter, cropped');
  cropped.setCropBox(50, 50, 400, 600);
  const trimmed = doc.addPage([612, 792]);
  label(trimmed, 'Page 5: Letter, trimmed');
  trimmed.setCropBox(0, 0, 500, 700);
  trimmed.setTrimBox(20, 20, 320, 420);
  const upside = doc.addPage([400, 300]);
  label(upside, 'Page 6: small, turned 270');
  upside.setRotation(degrees(270));
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

/** Pages that take their size and rotation from the page tree, through references. */
async function inheritedPdf(path: string): Promise<void> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([10, 10]), doc.addPage([10, 10])];
  for (const page of pages) page.node.delete(PDFName.of('MediaBox'));
  const tree = doc.catalog.Pages();
  tree.set(PDFName.of('MediaBox'), doc.context.register(doc.context.obj([0, 0, 300, 500])));
  tree.set(PDFName.of('Rotate'), doc.context.register(PDFNumber.of(90)));
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

/**
 * For each page, how many times the watermark is drawn on it: qpdf turns
 * the watermark page into a form on the page, and that form draws /Wm.
 */
async function watermarksPerPage(path: string): Promise<number[]> {
  const plain = `${path}.qdf.pdf`;
  // qpdf's QDF form leaves every stream uncompressed, so drawing operators can be counted.
  const result = await qpdf('--qdf', '--object-streams=disable', '--decrypt', path, plain);
  expect([0, 3]).toContain(result.code);
  const doc = await PDFDocument.load(await readFile(plain), { ignoreEncryption: true });
  return doc.getPages().map((page) => {
    const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xobjects) return 0;
    let draws = 0;
    for (const [, ref] of xobjects.entries()) {
      const form = doc.context.lookup(ref);
      if (!(form instanceof PDFStream)) continue;
      const inner = form.dict
        .lookupMaybe(PDFName.of('Resources'), PDFDict)
        ?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (!inner?.has(PDFName.of('Wm'))) continue;
      const content = Buffer.from(form.getContents()).toString('latin1');
      draws += content.match(/\/Wm Do/g)?.length ?? 0;
    }
    return draws;
  });
}

describe('PDFs', () => {
  let mixed: string;
  let plain: string;

  beforeAll(async () => {
    mixed = join(dir, 'mixed.pdf');
    await mixedPdf(mixed);
    plain = join(dir, 'plain.pdf');
    await makePdf(plain, 3);
  });

  it('reads each page as the reader sees it', async () => {
    expect(await pageSizes(qpdfPath(), mixed, testContext())).toEqual([
      { width: 595, height: 842 },
      { width: 842, height: 595 },
      { width: 842, height: 595 },
      { width: 400, height: 600 },
      { width: 320, height: 420 },
      { width: 300, height: 400 },
    ]);
    const inherited = join(dir, 'inherited.pdf');
    await inheritedPdf(inherited);
    expect(await pageSizes(qpdfPath(), inherited, testContext())).toEqual([
      { width: 500, height: 300 },
      { width: 500, height: 300 },
    ]);
  });

  it('watermarks every page of every size, keeping the pages as they were', async () => {
    const { outcome, outputPath } = await watermark(mixed);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Watermarked 6 pages.' });
    expect(outcome).not.toHaveProperty('warning');
    expect(await pageCount(outputPath)).toBe(6);
    expect(await watermarksPerPage(outputPath)).toEqual([1, 1, 1, 1, 1, 1]);

    const before = await PDFDocument.load(await readFile(mixed));
    const after = await PDFDocument.load(await readFile(outputPath));
    const shape = (doc: PDFDocument) =>
      doc
        .getPages()
        .map((page) => [page.getMediaBox(), page.getCropBox(), page.getRotation().angle]);
    expect(shape(after)).toEqual(shape(before));
  });

  it('repeats the text over a page when asked', async () => {
    const { outcome, outputPath } = await watermark(plain, { position: 'repeated' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Watermarked 3 pages.' });
    const draws = await watermarksPerPage(outputPath);
    expect(draws).toHaveLength(3);
    expect(new Set(draws).size).toBe(1);
    expect(draws[0]).toBe(
      layoutWatermark(
        { width: 300, height: 200 },
        outlineText('CONFIDENTIAL'),
        'repeated',
        'medium',
      ).length,
    );
  });

  it('writes the chosen colour and opacity, and no font', async () => {
    const { outputPath } = await watermark(plain, { color: 'red', opacity: 'strong' });
    const qdf = `${outputPath}.check.pdf`;
    await qpdf('--qdf', '--object-streams=disable', outputPath, qdf);
    const text = (await readFile(qdf)).toString('latin1');
    expect(text).toContain('0.827451 0.184314 0.184314 rg');
    expect(text).toMatch(/\/ca 0\.8\b/);
    // Only the Helvetica the original page uses; the watermark is outlined.
    expect(text.match(/\/Type \/Font\b/g)?.length ?? 0).toBe(1);
  });

  it('keeps the limits of a restricted PDF', async () => {
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(plain, restricted, { user: '', owner: 'owner-pw', restrict: true });
    const { outcome, outputPath } = await watermark(restricted);
    expect(outcome).toMatchObject({ status: 'done' });
    expect(await isEncrypted(outputPath)).toBe(true);
    // Encrypted, but opens without a password.
    expect((await qpdf('--requires-password', outputPath)).code).toBe(3);
    const shown = await qpdf('--show-encryption', outputPath);
    expect(shown.stdout).toMatch(/modify.*: not allowed/);
    expect(await watermarksPerPage(outputPath)).toEqual([1, 1, 1]);
  });

  it('skips a PDF that needs a password to open', async () => {
    const locked = join(dir, 'locked.pdf');
    await protectPdf(plain, locked, { user: 'secret', owner: 'secret2' });
    const { outcome, outputPath } = await watermark(locked);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('warns that a signature does not survive', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    const { outcome } = await watermark(signed);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Watermarked 1 page. The signature is not valid in this copy.',
      warning: true,
    });
  });

  it('refuses a file that is not really a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'this is not a pdf');
    const { outcome, outputPath } = await watermark(fake);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('refuses text it cannot draw, even if the check before the job was skipped', async () => {
    const { outcome } = await watermark(plain, { text: '机密' });
    expect(outcome).toMatchObject({ status: 'failed', code: 'error' });
    expect((outcome as { detail: string }).detail).toMatch(/cannot show/);
  });
});

// ---------------------------------------------------------------------------
// Pictures

/** Pixels, as RGBA, of the picture the way it is shown. */
async function pixels(path: string, animated = false) {
  const { data, info } = await sharp(path, animated ? { animated: true } : {})
    .autoOrient()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** How many pixels in the rows [top, bottom) are darker than `limit` (all channels). */
function darkIn(
  image: { data: Buffer; width: number },
  top: number,
  bottom: number,
  limit = 160,
): number {
  let dark = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const i = (y * image.width + x) * 4;
      if (image.data[i]! < limit && image.data[i + 1]! < limit && image.data[i + 2]! < limit)
        dark += 1;
    }
  }
  return dark;
}

describe('pictures', () => {
  const black = { color: 'black', opacity: 'strong' } as const;

  it('draws on a photo the way it is shown, and drops its details', async () => {
    const photo = join(dir, 'photo.jpg');
    // Stored 400×300, shown 300×400.
    await sharp({ create: { width: 400, height: 300, channels: 3, background: '#ffffff' } })
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toFile(photo);
    const { outcome, outputPath } = await watermark(photo, { ...black, position: 'top' });
    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome).not.toHaveProperty('detail');

    const meta = await sharp(outputPath).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 300, height: 400 });
    expect(meta.orientation).toBeUndefined();
    const image = await pixels(outputPath);
    expect(darkIn(image, 0, 40)).toBeGreaterThan(50);
    expect(darkIn(image, 60, 400)).toBe(0);
  });

  it('keeps the transparency of a PNG', async () => {
    const clear = join(dir, 'clear.png');
    await sharp({
      create: { width: 320, height: 160, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toFile(clear);
    const { outcome, outputPath } = await watermark(clear, {
      color: 'red',
      opacity: 'medium',
      position: 'across',
    });
    expect(outcome).toMatchObject({ status: 'done' });
    const image = await pixels(outputPath);
    expect((await sharp(outputPath).metadata()).hasAlpha).toBe(true);
    // The corners stay see-through; the middle has red, half covering.
    expect(image.data[3]).toBe(0);
    expect(image.data[image.data.length - 1]).toBe(0);
    let red = 0;
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = image.data[i + 3]!;
      expect(alpha).toBeLessThanOrEqual(130);
      // Edge pixels covered by a hair (alpha 1 or 2) lose their colour to
      // rounding, which no one can see.
      if (alpha >= 32) {
        expect(image.data[i]).toBeGreaterThan(150);
        red += 1;
      }
    }
    expect(red).toBeGreaterThan(100);
  });

  it('draws on every frame of an animation', async () => {
    const gif = join(dir, 'moving.gif');
    const [width, height] = [240, 120];
    const strip = Buffer.alloc(width * height * 3 * 3, 255);
    // A light square in a different place on each frame: the GIF encoder
    // merges frames that are the same.
    for (let frame = 0; frame < 3; frame += 1) {
      for (let y = 100; y < 110; y += 1) {
        for (let x = frame * 20; x < frame * 20 + 10; x += 1) {
          strip.fill(
            220,
            ((frame * height + y) * width + x) * 3,
            ((frame * height + y) * width + x + 1) * 3,
          );
        }
      }
    }
    await sharp(strip, { raw: { width, height: height * 3, channels: 3, pageHeight: height } })
      .gif()
      .toFile(gif);
    expect((await sharp(gif).metadata()).pages).toBe(3);

    const { outcome, outputPath } = await watermark(gif, { ...black, position: 'across' });
    expect(outcome).toMatchObject({ status: 'done' });
    const meta = await sharp(outputPath, { animated: true }).metadata();
    expect(meta).toMatchObject({ format: 'gif', pages: 3, width: 240, pageHeight: 120 });
    const frames = await pixels(outputPath, true);
    for (let frame = 0; frame < 3; frame += 1) {
      const top = frame * 120;
      expect(darkIn(frames, top + 45, top + 75)).toBeGreaterThan(100);
      expect(darkIn(frames, top, top + 30)).toBe(0);
    }
  });

  it('keeps the colour of the text on an animation whose own colours have none like it', async () => {
    // A GIF is saved with a palette of at most 256 colours. If the copy took
    // the original's palette (blues and greens only), red text would come out
    // in the nearest blue or green. Drawing the text makes sharp choose a new
    // palette; this would catch a version of sharp that stopped doing so.
    const gif = join(dir, 'blue-green.gif');
    const [width, height] = [256, 120];
    const strip = Buffer.alloc(width * height * 2 * 3);
    for (let frame = 0; frame < 2; frame += 1) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = ((frame * height + y) * width + x) * 3;
          strip[i + 1] = (x + frame * 40) & 255;
          strip[i + 2] = (y * 2) & 255;
        }
      }
    }
    await sharp(strip, { raw: { width, height: height * 2, channels: 3, pageHeight: height } })
      .gif({ colours: 256 })
      .toFile(gif);

    const { outcome, outputPath } = await watermark(gif, {
      color: 'red',
      opacity: 'strong',
      position: 'across',
    });
    expect(outcome).toMatchObject({ status: 'done' });
    const frames = await pixels(outputPath, true);
    for (let frame = 0; frame < 2; frame += 1) {
      let red = 0;
      for (let y = frame * height; y < (frame + 1) * height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          const [r, g, b] = [frames.data[i]!, frames.data[i + 1]!, frames.data[i + 2]!];
          if (r > 150 && r > g + 60 && r > b + 60) red += 1;
        }
      }
      expect(red).toBeGreaterThan(100);
    }
  });

  it('skips a picture with pages it could not keep', async () => {
    const pages = join(dir, 'pages.tif');
    await sharp(Buffer.alloc(100 * 300 * 3, 255), {
      raw: { width: 100, height: 300, channels: 3, pageHeight: 100 },
    })
      .tiff()
      .toFile(pages);
    expect((await sharp(pages).metadata()).pages).toBe(3);
    const { outcome, outputPath } = await watermark(pages);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'animated-unsupported',
      detail: 'Has 3 pages or frames, and a TIFF copy could keep only the first.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('saves a drawing as PNG and says so', async () => {
    const logo = join(dir, 'logo.svg');
    await writeFile(
      logo,
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150" viewBox="0 0 300 150">' +
        '<rect width="300" height="150" fill="#ffffff"/></svg>',
    );
    const { outcome, outputPath } = await watermark(logo, black, { outputExt: '.png' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Saved as PNG: SVG cannot be written.',
    });
    expect((await sharp(outputPath).metadata()).format).toBe('png');
    expect(darkIn(await pixels(outputPath), 0, 150)).toBeGreaterThan(100);
  });

  it('fails on a file that is not really a picture, leaving nothing behind', async () => {
    const fake = join(dir, 'fake.png');
    await writeFile(fake, 'this is not a png');
    const { outcome, outputPath } = await watermark(fake);
    expect(outcome.status).toBe('failed');
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('cancelling', () => {
  it.each(['pdf', 'png'])('stops a .%s without leaving an output', async (ext) => {
    const input = join(dir, `cancel.${ext}`);
    if (ext === 'pdf') await makePdf(input, 2);
    else
      await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(input);
    const controller = new AbortController();
    controller.abort();
    const { outcome, outputPath } = await watermark(input, {}, { signal: controller.signal });
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('leaves no partial or watermark files behind after the whole suite', async () => {
    const out = join(dir, 'output');
    const leftovers = existsSync(out)
      ? (await readdir(out)).filter(
          (name) => name.endsWith('.partial') || name.includes('.watermark.'),
        )
      : [];
    expect(leftovers).toEqual([]);
  });
});

describe('the preview', () => {
  it('shows nothing for text that cannot be drawn', () => {
    expect(watermarkPreview(options({ text: '' }))).toBeNull();
    expect(watermarkPreview(options({ text: '机密' }))).toBeNull();
  });

  it('draws the watermark on a sample page and photo, as the files get it', async () => {
    const preview = watermarkPreview(options({ color: 'black', opacity: 'strong' }))!;
    expect(preview).not.toBeNull();
    for (const svg of [preview.document, preview.picture]) {
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg.match(/<use /g)).toHaveLength(1);
    }
    // Rendered the way an <img> would, the text is there in the middle of the page.
    const page = await svgPixels(preview.document, 595, 842);
    expect(darkIn(page, 380, 460, 60)).toBeGreaterThan(500);
    const plain = await svgPixels(
      watermarkPreview(options({ color: 'white', opacity: 'faint' }))!.document,
      595,
      842,
    );
    expect(darkIn(plain, 380, 460, 60)).toBe(0);
  });

  it('is asked for with options the main process checks', () => {
    expect(Args.watermarkPreview.safeParse([options()]).success).toBe(true);
    expect(Args.watermarkPreview.safeParse([{ ...options(), position: 'left' }]).success).toBe(
      false,
    );
    expect(Args.watermarkPreview.safeParse([{ ...options(), extra: 1 }]).success).toBe(false);
    expect(Args.watermarkPreview.safeParse([options(), 'more']).success).toBe(false);
  });
});

async function svgPixels(svg: string, width: number, height: number) {
  const { data, info } = await sharp(Buffer.from(svg))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect([info.width, info.height]).toEqual([width, height]);
  return { data, width: info.width };
}
