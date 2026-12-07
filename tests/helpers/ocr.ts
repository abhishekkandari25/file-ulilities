import { existsSync, readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { degrees, PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import sharp from 'sharp';

// Fixtures for Make searchable: pages of large, clear words drawn as pixels,
// as a scanner would give them, with where each word's ink is known exactly.

/** The bundled English data, as `npm install` fetches it. */
export const ENG_DATA = join(process.cwd(), 'resources', 'tessdata', 'eng.traineddata');

/**
 * A language's data file prepared by `scripts/build-addon-mirror.mjs` in
 * release-addons/, or null when none has been prepared on this machine.
 */
export function mirroredData(code: string): string | null {
  const root = join(process.cwd(), 'release-addons');
  if (!existsSync(root)) return null;
  for (const release of readdirSync(root)) {
    const file = join(root, release, `${code}.traineddata`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** A box, in pixels from the top-left of the image (y down) or in points (y up), as used. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ScannedImage {
  /** Greyscale PNG, 8-bit. */
  png: Buffer;
  width: number;
  height: number;
  /** Where each word's ink is, in pixels. */
  boxes: Map<string, Box>;
}

/** Four words, two to a line: long, distinct, and read reliably. */
export const WORDS = ['WAREHOUSE', 'ELEPHANT', 'KEYBOARD', 'TELESCOPE'] as const;

/** The DPI fixtures are drawn at. */
export const FIXTURE_DPI = 300;

/** A page of `words` at FIXTURE_DPI, `widthPt` × `heightPt` points, two words to a line. */
export async function scannedImage(
  widthPt: number,
  heightPt: number,
  words: readonly string[] = WORDS,
): Promise<ScannedImage> {
  const width = Math.round((widthPt * FIXTURE_DPI) / 72);
  const height = Math.round((heightPt * FIXTURE_DPI) / 72);
  const cell = { width: Math.floor((width - 200) / 2), height: 180 };
  const places = words.map((word, index) => ({
    word,
    x: 100 + (index % 2) * cell.width,
    y: 260 + Math.floor(index / 2) * cell.height,
  }));
  const texts = places
    .map(
      ({ word, x, y }) =>
        `<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="72" fill="#000">${word}</text>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${texts}</svg>`;
  const raw = await sharp(Buffer.from(svg))
    .flatten({ background: '#ffffff' })
    .toColourspace('b-w')
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  const boxes = new Map<string, Box>();
  for (const { word, x, y } of places) {
    const region = { left: x - 20, right: x + cell.width - 40, top: y - 110, bottom: y + 40 };
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (let row = Math.max(0, region.top); row < Math.min(height, region.bottom); row += 1) {
      for (let col = Math.max(0, region.left); col < Math.min(width, region.right); col += 1) {
        if (raw.data[row * width + col]! < 128) {
          box.left = Math.min(box.left, col);
          box.right = Math.max(box.right, col + 1);
          box.top = Math.min(box.top, row);
          box.bottom = Math.max(box.bottom, row + 1);
        }
      }
    }
    if (!Number.isFinite(box.left)) throw new Error(`The word ${word} was not drawn.`);
    boxes.set(word, box);
  }
  const png = await sharp(raw.data, { raw: { width, height, channels: 1 } })
    .png()
    .withMetadata({ density: FIXTURE_DPI })
    .toBuffer();
  return { png, width, height, boxes };
}

/** How a page of a fixture PDF is made. */
export type FixturePage =
  | {
      kind: 'scan';
      placement?: 'upright' | 'rotate-90' | 'crop' | 'upside-down';
      words?: readonly string[];
    }
  | { kind: 'text'; text?: string };

/** Where a scanned page's words are expected, in the page's own space (points, y up). */
export interface FixtureLayout {
  page: number;
  boxes: Map<string, Box>;
}

/** The shown size of every scanned page: 6 × 4 inches. */
export const PAGE_PT = { width: 432, height: 288 };
/** The crop box's offset on a 'crop' page. */
export const CROP_OFFSET = { x: 100, y: 150 };

/**
 * A PDF of `pages`. Scanned pages hold only an image of words (no text);
 * text pages hold a line of real text. Returns where each scanned page's
 * words are in its own space, as a reader should find them.
 */
export async function fixturePdf(
  path: string,
  pages: readonly FixturePage[],
): Promise<FixtureLayout[]> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const layouts: FixtureLayout[] = [];
  for (const [index, spec] of pages.entries()) {
    if (spec.kind === 'text') {
      const page = doc.addPage([PAGE_PT.width, PAGE_PT.height]);
      page.drawText(spec.text ?? 'This page already has plenty of real text in it.', {
        x: 30,
        y: 150,
        size: 14,
        font,
      });
      continue;
    }
    const scan = await scannedImage(PAGE_PT.width, PAGE_PT.height, spec.words ?? WORDS);
    const image = await doc.embedPng(scan.png);
    const { width: w, height: h } = PAGE_PT;
    const scale = 72 / FIXTURE_DPI;
    // Shown position (X right, Y down from the shown page's top-left, in points)
    // to the page's own space.
    let toPage: (X: number, Y: number) => { x: number; y: number };
    switch (spec.placement ?? 'upright') {
      case 'rotate-90': {
        // Shown turned a quarter clockwise: the page's own space is h × w, and
        // its origin is the shown top-left, x down the shown page, y across.
        const page = doc.addPage([h, w]);
        page.setRotation(degrees(90));
        page.drawImage(image, { x: h, y: 0, width: w, height: h, rotate: degrees(90) });
        toPage = (X, Y) => ({ x: Y, y: X });
        break;
      }
      case 'upside-down': {
        // Scanned the wrong way up: the image turned half a turn on an upright page.
        const page = doc.addPage([w, h]);
        page.drawImage(image, { x: w, y: h, width: w, height: h, rotate: degrees(180) });
        toPage = (X, Y) => ({ x: w - X, y: Y });
        break;
      }
      case 'crop': {
        const page = doc.addPage([w + 200, h + 300]);
        page.setCropBox(CROP_OFFSET.x, CROP_OFFSET.y, w, h);
        page.drawImage(image, { x: CROP_OFFSET.x, y: CROP_OFFSET.y, width: w, height: h });
        toPage = (X, Y) => ({ x: CROP_OFFSET.x + X, y: CROP_OFFSET.y + h - Y });
        break;
      }
      default: {
        const page = doc.addPage([w, h]);
        page.drawImage(image, { x: 0, y: 0, width: w, height: h });
        toPage = (X, Y) => ({ x: X, y: h - Y });
      }
    }
    const boxes = new Map<string, Box>();
    for (const [word, px] of scan.boxes) {
      const a = toPage(px.left * scale, px.top * scale);
      const b = toPage(px.right * scale, px.bottom * scale);
      boxes.set(word, {
        left: Math.min(a.x, b.x),
        right: Math.max(a.x, b.x),
        bottom: Math.min(a.y, b.y),
        top: Math.max(a.y, b.y),
      });
    }
    layouts.push({ page: index, boxes });
  }
  await writeFile(path, await doc.save());
  return layouts;
}

/** How much of `inner`'s area lies inside `outer` (0..1). Boxes in points, y up. */
export function overlap(inner: Box, outer: Box): number {
  const width = Math.max(0, Math.min(inner.right, outer.right) - Math.max(inner.left, outer.left));
  const height = Math.max(0, Math.min(inner.top, outer.top) - Math.max(inner.bottom, outer.bottom));
  const area = (inner.right - inner.left) * (inner.top - inner.bottom);
  return area > 0 ? (width * height) / area : 0;
}

/**
 * A TIFF of several greyscale pages, uncompressed, each `dpi` pixels per inch,
 * written by hand: sharp writes only one page.
 */
export function multiPageTiff(
  pages: readonly { data: Buffer; width: number; height: number }[],
  dpi = FIXTURE_DPI,
): Buffer {
  const ENTRIES = 12;
  const ifdBytes = 2 + ENTRIES * 12 + 4;
  const parts: Buffer[] = [];
  let offset = 8;
  const header = Buffer.alloc(8);
  header.write('II', 0, 'latin1');
  header.writeUInt16LE(42, 2);
  header.writeUInt32LE(offset, 4);
  parts.push(header);
  for (const [index, page] of pages.entries()) {
    const ifdAt = offset;
    const resolutionAt = ifdAt + ifdBytes;
    const pixelsAt = resolutionAt + 8;
    const ifd = Buffer.alloc(ifdBytes + 8);
    ifd.writeUInt16LE(ENTRIES, 0);
    const entries: [number, number, number, number][] = [
      [256, 4, 1, page.width],
      [257, 4, 1, page.height],
      [258, 3, 1, 8],
      [259, 3, 1, 1],
      [262, 3, 1, 1],
      [273, 4, 1, pixelsAt],
      [277, 3, 1, 1],
      [278, 4, 1, page.height],
      [279, 4, 1, page.width * page.height],
      [282, 5, 1, resolutionAt],
      [283, 5, 1, resolutionAt],
      [296, 3, 1, 2],
    ];
    for (const [n, [tag, type, count, value]] of entries.entries()) {
      const at = 2 + n * 12;
      ifd.writeUInt16LE(tag, at);
      ifd.writeUInt16LE(type, at + 2);
      ifd.writeUInt32LE(count, at + 4);
      if (type === 3) ifd.writeUInt16LE(value, at + 8);
      else ifd.writeUInt32LE(value, at + 8);
    }
    const next = index + 1 < pages.length ? pixelsAt + page.width * page.height : 0;
    ifd.writeUInt32LE(next, 2 + ENTRIES * 12);
    ifd.writeUInt32LE(dpi, ifdBytes);
    ifd.writeUInt32LE(1, ifdBytes + 4);
    parts.push(ifd, page.data.subarray(0, page.width * page.height));
    offset = pixelsAt + page.width * page.height;
  }
  return Buffer.concat(parts);
}

/** A scanned page's pixels: 8-bit grey, as `multiPageTiff` takes them. */
export async function scannedPixels(
  widthPt: number,
  heightPt: number,
  words: readonly string[],
): Promise<{ data: Buffer; width: number; height: number; boxes: Map<string, Box> }> {
  const scan = await scannedImage(widthPt, heightPt, words);
  const { data } = await sharp(scan.png)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: scan.width, height: scan.height, boxes: scan.boxes };
}

/** Where a box of pixels at FIXTURE_DPI lies on an upright page `heightPt` tall, in points, y up. */
export function pixelsToPoints(box: Box, heightPt: number): Box {
  const scale = 72 / FIXTURE_DPI;
  return {
    left: box.left * scale,
    right: box.right * scale,
    top: heightPt - box.top * scale,
    bottom: heightPt - box.bottom * scale,
  };
}
