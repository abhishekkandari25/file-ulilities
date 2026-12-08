import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { PDFNumber } from '@cantoo/pdf-lib';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { PdfCompressLevel } from '@shared/tools/pdf-compress';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { isEncrypted, pageCount, protectPdf, qpdf } from './helpers/pdf';

// Medium and Aggressive: pictures inside real (generated) PDFs are scaled
// down and re-encoded, and everything that must not be touched is not.

sharp.cache(false);

const A4 = { width: 595, height: 842 };
const QUADRANTS = [
  [200, 60, 50],
  [60, 170, 80],
  [50, 80, 200],
  [230, 220, 90],
] as const;

let dir: string;
let count = 0;

/** A "photo": four coloured quarters with grain, so both colour and detail can be checked. */
async function photo(width: number, height: number, channels: 1 | 3 = 3): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * channels);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const colour = QUADRANTS[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)]!;
      // Math.imul keeps this exact; a plain multiply overflows a double and the
      // "grain" degenerates into a repeating pattern that deflates to nothing.
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const grain = ((seed >>> 16) % 41) - 20;
      for (let c = 0; c < channels; c += 1) {
        const base = channels === 1 ? (colour[0] + colour[1] + colour[2]) / 3 : colour[c]!;
        raw[(y * width + x) * channels + c] = Math.max(0, Math.min(255, base + grain));
      }
    }
  }
  return raw;
}

const jpegOf = (raw: Buffer, width: number, height: number, channels: 1 | 3 = 3) =>
  sharp(raw, { raw: { width, height, channels } })
    .toColourspace(channels === 1 ? 'b-w' : 'srgb')
    .jpeg({ quality: 92 })
    .toBuffer();

interface Picture {
  width: number;
  height: number;
  filter: string;
  colorSpace: string;
  bytes: Buffer;
}

/** Every picture stored in a PDF, as it is stored. */
async function picturesIn(path: string): Promise<Picture[]> {
  const doc = await PDFDocument.load(await readFile(path));
  const out: Picture[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const num = (key: string) => (object.dict.lookup(PDFName.of(key)) as PDFNumber).asNumber();
    out.push({
      width: num('Width'),
      height: num('Height'),
      filter: String(object.dict.lookup(PDFName.of('Filter'))),
      colorSpace: String(object.dict.lookup(PDFName.of('ColorSpace'))),
      bytes: Buffer.from(object.contents),
    });
  }
  return out;
}

/** Mean colour of each quarter of a JPEG, to catch shifted, swapped or inverted colours. */
async function quarterColours(jpeg: Buffer): Promise<number[][]> {
  const { data, info } = await sharp(jpeg)
    .resize(2, 2, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    out.push(Array.from(data.subarray(i * info.channels, i * info.channels + info.channels)));
  }
  return out;
}

async function compress(
  inputPath: string,
  level: PdfCompressLevel,
  includeSigned = false,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'output', `${count}.pdf`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'pdf-compress',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: { level, includeSigned },
  };
  return { outcome: await runTask(task, testContext()), outputPath };
}

/** A scanned document: one full-page JPEG per page, at 200 dpi. */
async function scannedPdf(path: string, pages: number, channels: 1 | 3 = 3): Promise<void> {
  const width = 1654;
  const height = 2339;
  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(
    await jpegOf(await photo(width, height, channels), width, height, channels),
  );
  for (let i = 0; i < pages; i += 1) {
    doc.addPage([A4.width, A4.height]).drawImage(image, { x: 0, y: 0, ...A4 });
  }
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdf-pictures-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('scanned pages', () => {
  let scan: string;
  const sizes: Partial<Record<PdfCompressLevel, number>> = {};

  beforeAll(async () => {
    scan = join(dir, 'scan.pdf');
    await scannedPdf(scan, 2);
  });

  it.each([
    ['medium', 150],
    ['aggressive', 100],
  ] as const)('%s brings a 200 dpi scan down to about %d dpi', async (level, dpi) => {
    const { outcome, outputPath } = await compress(scan, level);
    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome.status === 'done' && outcome.warning).toBeFalsy();

    const [picture] = await picturesIn(outputPath);
    const inchesWide = A4.width / 72;
    expect(Math.abs(picture!.width / inchesWide - dpi)).toBeLessThan(3);
    expect(picture!.width / picture!.height).toBeCloseTo(1654 / 2339, 2);
    expect(picture!.filter).toBe('/DCTDecode');

    sizes[level] = (await stat(outputPath)).size;
    expect(sizes[level]).toBeLessThan((await stat(scan)).size * 0.6);
    expect(await pageCount(outputPath)).toBe(2);
    expect((await qpdf('--check', outputPath)).code).toBe(0);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
    expect(existsSync(`${outputPath}.partial.pictures`)).toBe(false);
  });

  it('Aggressive is smaller than Medium, and Light gains almost nothing here', async () => {
    expect(sizes.aggressive!).toBeLessThan(sizes.medium!);
    const light = await compress(scan, 'light');
    // Nothing lossless is left to gain on a scan: skipped, or a sliver smaller.
    if (light.outcome.status === 'done') {
      expect(light.outcome.outputBytes).toBeGreaterThan((await stat(scan)).size * 0.95);
    } else {
      expect(light.outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    }
  });

  it('keeps every colour where it was', async () => {
    const [before] = await picturesIn(scan);
    const { outputPath } = await compress(scan, 'aggressive');
    const [after] = await picturesIn(outputPath);
    const was = await quarterColours(before!.bytes);
    const is = await quarterColours(after!.bytes);
    for (let quarter = 0; quarter < 4; quarter += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        expect(Math.abs(was[quarter]![channel]! - is[quarter]![channel]!)).toBeLessThan(10);
      }
    }
  });

  it('keeps a grey scan grey', async () => {
    const grey = join(dir, 'grey-scan.pdf');
    await scannedPdf(grey, 1, 1);
    const { outcome, outputPath } = await compress(grey, 'medium');
    expect(outcome.status).toBe('done');
    const [picture] = await picturesIn(outputPath);
    expect(picture!.colorSpace).toBe('/DeviceGray');
    expect((await sharp(picture!.bytes).metadata()).channels).toBe(1);
  });

  it('does not shrink the same file twice over', async () => {
    const first = await compress(scan, 'medium');
    const again = await compress(first.outputPath, 'medium');
    expect(again.outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    expect(existsSync(again.outputPath)).toBe(false);
  });
});

describe('pictures that must be handled with care', () => {
  it('re-encodes a picture that is small on the page without making it coarser', async () => {
    const doc = await PDFDocument.create();
    const image = await doc.embedJpg(await jpegOf(await photo(600, 400), 600, 400));
    doc.addPage([A4.width, A4.height]).drawImage(image, { x: 50, y: 500, width: 150, height: 100 });
    const path = join(dir, 'small-on-page.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));

    const { outcome, outputPath } = await compress(path, 'medium');
    expect(outcome.status).toBe('done');
    const [picture] = await picturesIn(outputPath);
    // How large it is drawn is not known, so its pixels are all kept.
    expect([picture!.width, picture!.height]).toEqual([600, 400]);
  });

  it('turns a losslessly stored photo into a JPEG, undoing PNG-style prediction first', async () => {
    const width = 900;
    const height = 600;
    const raw = await photo(width, height);
    // Store it the way PNG-derived images are: each row prefixed by a filter
    // byte, here "Sub" (each byte minus the one a pixel to its left).
    const rowBytes = width * 3;
    const filtered = Buffer.alloc((rowBytes + 1) * height);
    for (let y = 0; y < height; y += 1) {
      filtered[y * (rowBytes + 1)] = 1;
      for (let i = 0; i < rowBytes; i += 1) {
        const left = i >= 3 ? raw[y * rowBytes + i - 3]! : 0;
        filtered[y * (rowBytes + 1) + 1 + i] = (raw[y * rowBytes + i]! - left) & 0xff;
      }
    }
    const doc = await PDFDocument.create();
    const page = doc.addPage([450, 300]);
    const dict = doc.context.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width },
    });
    const ref = doc.context.register(PDFRawStream.of(dict, deflateSync(filtered)));
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: ref } }));
    const content = doc.context.register(
      doc.context.flateStream(new TextEncoder().encode('q 450 0 0 300 0 0 cm /Im0 Do Q')),
    );
    page.node.set(PDFName.of('Contents'), content);
    const path = join(dir, 'lossless-photo.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));

    const { outcome, outputPath } = await compress(path, 'medium');
    expect(outcome).toMatchObject({ status: 'done' });
    const [picture] = await picturesIn(outputPath);
    expect(picture!.filter).toBe('/DCTDecode');
    // 900 px over 6.25 in is 144 dpi: already under Medium's 150, so not scaled.
    expect([picture!.width, picture!.height]).toEqual([width, height]);

    // If the prediction were undone wrongly the picture would be garbage.
    const was = await quarterColours(await jpegOf(raw, width, height));
    const is = await quarterColours(picture!.bytes);
    for (let quarter = 0; quarter < 4; quarter += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        expect(Math.abs(was[quarter]![channel]! - is[quarter]![channel]!)).toBeLessThan(10);
      }
    }
  });

  it('leaves flat artwork lossless, because JPEG would smear it', async () => {
    const width = 1200;
    const height = 800;
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const stripe = Math.floor(y / 40) % 2 === 0;
        raw.set(stripe ? [250, 250, 250] : [20, 60, 140], (y * width + x) * 3);
      }
    }
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(
      await sharp(raw, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer(),
    );
    doc.addPage([300, 200]).drawImage(image, { x: 0, y: 0, width: 300, height: 200 });
    const path = join(dir, 'diagram.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));
    const [before] = await picturesIn(path);

    const { outcome, outputPath } = await compress(path, 'aggressive');
    if (outcome.status === 'done') {
      const [after] = await picturesIn(outputPath);
      expect(after!.filter).toBe('/FlateDecode');
      expect([after!.width, after!.height]).toEqual([before!.width, before!.height]);
    } else {
      expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    }
  });

  it('does not touch a CMYK picture', async () => {
    const width = 1400;
    const height = 1000;
    const cmyk = await sharp(await photo(width, height), { raw: { width, height, channels: 3 } })
      .toColourspace('cmyk')
      .jpeg({ quality: 92 })
      .toBuffer();
    expect((await sharp(cmyk).metadata()).channels).toBe(4);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.drawImage(await doc.embedJpg(cmyk), { x: 0, y: 0, width: 300, height: 200 });
    for (let i = 0; i < 40; i += 1)
      page.drawText(`line ${i} of text`, { x: 5, y: 190 - i * 4, size: 4, font });
    const path = join(dir, 'cmyk.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));
    const [before] = await picturesIn(path);

    const { outcome, outputPath } = await compress(path, 'aggressive');
    if (outcome.status === 'done') {
      const [after] = await picturesIn(outputPath);
      expect(Buffer.compare(before!.bytes, after!.bytes)).toBe(0);
      expect(after!.colorSpace).toBe('/DeviceCMYK');
    } else {
      expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    }
  });

  it('never re-encodes a transparency mask', async () => {
    const width = 1000;
    const height = 700;
    const rgb = await photo(width, height);
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
      // A grainy mask, so that it does not pack small enough to count as flat artwork.
      rgba[i * 4 + 3] = (i * 2654435761) % 256;
    }
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(
      await sharp(rgba, { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer(),
    );
    doc.addPage([500, 350]).drawImage(image, { x: 0, y: 0, width: 500, height: 350 });
    const path = join(dir, 'transparent.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));
    const masksBefore = (await picturesIn(path)).filter((p) => p.colorSpace === '/DeviceGray');
    expect(masksBefore).toHaveLength(1);

    const { outcome, outputPath } = await compress(path, 'medium');
    expect(outcome.status).toBe('done');
    const after = await picturesIn(outputPath);
    const mask = after.find((p) => p.colorSpace === '/DeviceGray')!;
    expect(mask.filter).toBe('/FlateDecode');
    expect([mask.width, mask.height]).toEqual([width, height]);
    // The picture it masks was still worth shrinking.
    expect(after.find((p) => p.colorSpace !== '/DeviceGray')!.filter).toBe('/DCTDecode');
  });
});

describe('documents that need a decision', () => {
  it('will not strip restrictions as a side effect of compressing', async () => {
    const scan = join(dir, 'restricted-source.pdf');
    await scannedPdf(scan, 1);
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(scan, restricted, { user: '', owner: 'owner', restrict: true });

    const { outcome, outputPath } = await compress(restricted, 'medium');
    expect(outcome).toMatchObject({ status: 'skipped', code: 'restricted' });
    expect(outcome.status === 'skipped' && outcome.detail).toMatch(/Unlock it first, or use Light/);
    expect(existsSync(outputPath)).toBe(false);
    // Light can still re-pack it, and it stays restricted.
    const light = await compress(restricted, 'light');
    if (light.outcome.status === 'done') expect(await isEncrypted(light.outputPath)).toBe(true);
  });

  it('falls back to a lossless re-pack when the pictures cannot be read', async () => {
    // A text PDF with a "picture" whose data is nonsense.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    for (let l = 0; l < 50; l += 1) {
      page.drawText(`${l} The quick brown fox jumps over the lazy dog, again and again.`, {
        x: 40,
        y: 800 - l * 15,
        size: 9,
        font,
      });
    }
    const dict = doc.context.obj({
      Type: 'XObject',
      Subtype: 'Image',
      Width: 800,
      Height: 600,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'DCTDecode',
    });
    doc.context.register(PDFRawStream.of(dict, Buffer.from('not a jpeg at all'.repeat(500))));
    const path = join(dir, 'bad-picture.pdf');
    await writeFile(path, await doc.save({ useObjectStreams: false }));

    const { outcome, outputPath } = await compress(path, 'medium');
    expect(outcome.status).toBe('done');
    expect(await pageCount(outputPath)).toBe(1);
  });
});
