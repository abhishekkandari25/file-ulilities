import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, type PDFRef } from '@cantoo/pdf-lib';
import type { Metadata, Sharp } from 'sharp';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { MAX_OCR_IMAGE_PIXELS, MAX_OCR_PAGES, MAX_OCR_PIXELS } from '@shared/tools/pdf-ocr';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { OcrEngine, type GreyImage, type OcrSetup } from '../../lib/tesseract';
import { openImage, openSource, type ImageSource } from '../images/source';
import { count, foundText, pageProgress, type Failure } from './common';
import { TextLayerWriter, type Point } from './text-layer';

// An image becomes a PDF page of the image's real size, holding the image
// and, over it, the text read from it. A JPEG goes in unchanged (PDF holds
// JPEG as it is), turned upright by how it is placed; anything else is held
// without loss: black-and-white scans at one bit per pixel, the rest as the
// PNG-style compressed pixels that PDF also takes as they are.

const READ_START = 0.02;
const READ_END = 0.95;

/** A resolution a file states is believed between these; outside them it is a camera's or a screen's default. */
const MIN_STATED_DPI = 96;
const MAX_STATED_DPI = 2400;
/** An image with no believable resolution fills an A4 page's long side (11.69 inches), at no less than 72 DPI. */
const A4_LONG_INCHES = 11.69;
const MIN_DPI = 72;
/**
 * Images of lower resolution than this are read at twice their size: small
 * text reads far better larger. Above it, enlarging only slows reading down
 * (and made accented capitals read worse in testing).
 */
const LOW_DPI = 150;
/** Reading an image's size and pages; nothing is decoded, so no pixel limit is needed. */
const HEADER_ONLY = { limitInputPixels: false } as const;

/** Worded as the other image tools word it. */
export const UNREADABLE: Failure = {
  status: 'failed',
  code: 'unsupported',
  detail: 'Not a supported image, or the file is damaged.',
};

/**
 * What the image decoder throws for a file it cannot read: not a stop, and
 * not a file-system error, which the caller words itself.
 */
export const isDecodeError = (error: unknown): boolean =>
  error instanceof Error &&
  error.name !== 'AbortError' &&
  typeof (error as NodeJS.ErrnoException).code !== 'string';

/** An image XObject: its compressed data and its dictionary. */
interface ImageXObject {
  data: Uint8Array;
  dict: Record<string, string | number | Record<string, string | number>>;
}

export interface PreparedPage {
  /** The page, in points. */
  width: number;
  height: number;
  /** Adds the image to the document; `matrix` draws it upright over the whole page. */
  draw(pdf: PDFDocument): Promise<{ ref: PDFRef; matrix: number[] }>;
  /** What is read. */
  grey: GreyImage;
  /** The resolution `grey` is read at. */
  dpi: number;
}

/**
 * The image's pages as their headers describe them (one, but for a TIFF), or
 * why it is not read: damaged, too many pages, or too large to decode.
 */
export async function imagePages(source: ImageSource): Promise<Metadata[] | Outcome> {
  let first: Metadata;
  try {
    // The header alone, whatever its size: the limit below says no in words.
    first = await openImage(source, HEADER_ONLY).metadata();
  } catch (error) {
    if (isDecodeError(error)) return UNREADABLE;
    throw error;
  }
  // Only TIFF has pages; other formats' frames are an animation, of which the first is read.
  const pages = first.format === 'tiff' ? Math.max(1, first.pages ?? 1) : 1;
  if (pages > MAX_OCR_PAGES) {
    return {
      status: 'skipped',
      code: 'too-large',
      detail: `It has ${count(pages, 'page')}. This tool reads up to ${MAX_OCR_PAGES.toLocaleString('en-US')} pages at a time.`,
    };
  }
  const metas: Metadata[] = [];
  for (let page = 0; page < pages; page += 1) {
    let meta = first;
    try {
      if (pages > 1) meta = await openImage(source, { ...HEADER_ONLY, page }).metadata();
    } catch (error) {
      if (isDecodeError(error)) return UNREADABLE;
      throw error;
    }
    metas.push(meta);
    const { width, height } = uprightSize(meta);
    if (width * height > MAX_OCR_IMAGE_PIXELS) {
      const megapixels = Math.round((width * height) / 1_000_000).toLocaleString('en-US');
      return {
        status: 'skipped',
        code: 'too-large',
        detail: `${pages > 1 ? `Page ${page + 1} is` : 'It is'} ${megapixels} megapixels. This tool reads images up to ${MAX_OCR_IMAGE_PIXELS / 1_000_000} megapixels.`,
      };
    }
  }
  return metas;
}

/** Turns an image (or each page of a TIFF) into a searchable PDF. */
export async function ocrImage(
  task: SingleTask,
  ctx: JobContext,
  setup: OcrSetup,
): Promise<Outcome> {
  const source = await openSource(task.inputPath);
  const metas = await imagePages(source);
  if (!Array.isArray(metas)) return metas;
  const pages = metas.length;
  throwIfAborted(ctx.signal);

  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setProducer('File Utilities');
  pdf.setCreator('File Utilities');
  const writer = new TextLayerWriter(pdf);
  const engine = await OcrEngine.start(setup, ctx.signal);
  let withText = 0;
  try {
    for (let page = 0; page < pages; page += 1) {
      throwIfAborted(ctx.signal);
      let prepared: PreparedPage;
      try {
        prepared = await preparePage(task.inputPath, source, metas[page]!, pages > 1 ? page : null);
      } catch (error) {
        if (ctx.signal.aborted || !isDecodeError(error)) throw error;
        return pages > 1
          ? {
              ...UNREADABLE,
              detail: `Page ${page + 1} is damaged, or is not an image this tool can read.`,
            }
          : UNREADABLE;
      }
      throwIfAborted(ctx.signal);

      const added = pdf.addPage([prepared.width, prepared.height]);
      const { ref, matrix } = await prepared.draw(pdf);
      const { context } = pdf;
      added.node.set(PDFName.of('Resources'), context.obj({ XObject: { Img: ref } }));
      added.node.set(
        PDFName.of('Contents'),
        context.register(
          context.stream(`q ${matrix.map((value) => +value.toFixed(6)).join(' ')} cm /Img Do Q\n`),
        ),
      );

      const read = await engine.read(prepared.grey, prepared.dpi, (fraction) =>
        ctx.progress(task.jobId, pageProgress(READ_START, READ_END, pages, page, fraction)),
      );
      if (foundText(read.text)) {
        await writer.add(page, read.pdf, {
          topLeft: { x: 0, y: prepared.height },
          topRight: { x: prepared.width, y: prepared.height },
          bottomLeft: { x: 0, y: 0 },
        });
        withText += 1;
      }
      ctx.progress(task.jobId, pageProgress(READ_START, READ_END, pages, page, 1));
    }
  } finally {
    await engine.stop();
  }
  throwIfAborted(ctx.signal);

  const bytes = await pdf.save();
  throwIfAborted(ctx.signal);
  await writeFileAtomic(task.outputPath, bytes);
  ctx.progress(task.jobId, 1);

  if (withText === 0) {
    return {
      status: 'done',
      outputBytes: bytes.length,
      warning: true,
      detail:
        pages === 1
          ? 'No text was found, so the PDF holds only the image.'
          : 'No text was found on any page, so the PDF holds only the images.',
    };
  }
  if (withText < pages) {
    return {
      status: 'done',
      outputBytes: bytes.length,
      warning: true,
      detail: `Added text to ${withText.toLocaleString('en-US')} of ${count(pages, 'page')}; no text was found on ${(pages - withText).toLocaleString('en-US')}.`,
    };
  }
  return {
    status: 'done',
    outputBytes: bytes.length,
    detail: pages === 1 ? 'Added text to the image.' : `Added text to all ${count(pages, 'page')}.`,
  };
}

/** The image's size as it is shown, its EXIF orientation applied. */
function uprightSize(meta: Metadata): { width: number; height: number } {
  const turned = (meta.orientation ?? 1) >= 5;
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  return turned ? { width: height, height: width } : { width, height };
}

/** Pixels per inch: as the file says when that is believable, else so that it fills an A4 page. */
export function imageDpi(density: number | undefined, width: number, height: number): number {
  if (density !== undefined && density >= MIN_STATED_DPI && density <= MAX_STATED_DPI) {
    return density;
  }
  return Math.max(MIN_DPI, Math.max(width, height) / A4_LONG_INCHES);
}

/** One page of an image, ready to be read and, when asked, drawn into a PDF. */
export async function preparePage(
  inputPath: string,
  source: ImageSource,
  meta: Metadata,
  page: number | null,
): Promise<PreparedPage> {
  const open = (): Sharp => openImage(source, page === null ? {} : { page });
  const upright = uprightSize(meta);
  const dpi = imageDpi(meta.density, upright.width, upright.height);
  const width = (upright.width * 72) / dpi;
  const height = (upright.height * 72) / dpi;

  // What is read: greyscale, upright, and at a size Tesseract reads well.
  const pixels = upright.width * upright.height;
  const scale =
    pixels > MAX_OCR_PIXELS
      ? Math.sqrt(MAX_OCR_PIXELS / pixels)
      : dpi < LOW_DPI && pixels * 4 <= MAX_OCR_PIXELS
        ? 2
        : 1;
  let reading = open().autoOrient().flatten({ background: '#ffffff' }).toColourspace('b-w');
  if (scale !== 1) {
    reading = reading.resize(
      Math.max(1, Math.round(upright.width * scale)),
      Math.max(1, Math.round(upright.height * scale)),
      { fit: 'fill', kernel: scale > 1 ? 'cubic' : 'lanczos3' },
    );
  }
  const read = await reading.extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  const grey: GreyImage = { data: read.data, width: read.info.width, height: read.info.height };

  const jpeg =
    page === null &&
    source.native &&
    meta.format === 'jpeg' &&
    (meta.channels === 1 || meta.channels === 3) &&
    meta.space !== 'cmyk';
  const bilevel = meta.bitsPerSample === 1 && (meta.channels ?? 0) <= 2;

  return {
    width,
    height,
    grey,
    dpi: (dpi * read.info.width) / Math.max(1, upright.width),
    async draw(pdf) {
      if (jpeg) {
        const image = await pdf.embedJpg(await readFile(inputPath));
        return { ref: image.ref, matrix: orientedMatrix(meta.orientation ?? 1, width, height) };
      }
      const shown = open().autoOrient();
      const image = bilevel
        ? await bilevelImage(shown)
        : await losslessImage(shown, (meta.channels ?? 3) <= 2);
      return {
        ref: pdf.context.register(pdf.context.stream(image.data, image.dict)),
        matrix: [width, 0, 0, height, 0, 0],
      };
    },
  };
}

function flateImage(
  data: Uint8Array,
  width: number,
  height: number,
  colorSpace: 'DeviceGray' | 'DeviceRGB',
  bits: number,
): ImageXObject {
  return {
    data: deflateSync(data),
    dict: {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      ColorSpace: colorSpace,
      BitsPerComponent: bits,
      Filter: 'FlateDecode',
    },
  };
}

/** One bit per pixel, packed and compressed: black-and-white scans stay small. */
async function bilevelImage(image: Sharp): Promise<ImageXObject> {
  const raw = await image
    .flatten({ background: '#ffffff' })
    .toColourspace('b-w')
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = raw.info;
  const rowBytes = Math.ceil(width / 8);
  const packed = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const out = y * rowBytes;
    for (let x = 0; x < width; x += 1) {
      // A set bit is white, as in the image; a clear one black.
      if (raw.data[row + x]! >= 128) packed[out + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return flateImage(packed, width, height, 'DeviceGray', 1);
}

/**
 * Every pixel kept: sharp compresses them as a PNG, and the PNG's compressed
 * data goes into the PDF as it is (PDF undoes PNG's row filters itself).
 */
async function losslessImage(image: Sharp, grey: boolean): Promise<ImageXObject> {
  const flat = image.flatten({ background: '#ffffff' }).toColourspace(grey ? 'b-w' : 'srgb');
  const png = parsePng(
    await flat.png({ compressionLevel: 6, adaptiveFiltering: true, palette: false }).toBuffer(),
  );
  if (png) {
    const colors = png.colorType === 0 ? 1 : 3;
    return {
      data: png.data,
      dict: {
        Type: 'XObject',
        Subtype: 'Image',
        Width: png.width,
        Height: png.height,
        ColorSpace: colors === 1 ? 'DeviceGray' : 'DeviceRGB',
        BitsPerComponent: png.bitDepth,
        Filter: 'FlateDecode',
        DecodeParms: {
          Predictor: 15,
          Colors: colors,
          BitsPerComponent: png.bitDepth,
          Columns: png.width,
        },
      },
    };
  }
  // A PNG of a kind PDF cannot take as it is: the pixels, compressed plainly.
  const raw = await flat.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = raw.info;
  return flateImage(raw.data, width, height, channels === 1 ? 'DeviceGray' : 'DeviceRGB', 8);
}

/**
 * The compressed pixels of a PNG that PDF can read as they are: greyscale or
 * RGB, 8 or 16 bits, not interlaced. Null for any other PNG.
 */
export function parsePng(
  file: Uint8Array,
): { width: number; height: number; bitDepth: number; colorType: number; data: Uint8Array } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (file.length < 8 || signature.some((byte, index) => file[index] !== byte)) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const idat: Uint8Array[] = [];
  let header: { width: number; height: number; bitDepth: number; colorType: number } | null = null;
  for (let offset = 8; offset + 12 <= file.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...file.subarray(offset + 4, offset + 8));
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (data.length !== length) return null;
    if (type === 'IHDR') {
      if (length < 13 || data[12] !== 0) return null;
      header = {
        width: view.getUint32(offset + 8),
        height: view.getUint32(offset + 12),
        bitDepth: data[8]!,
        colorType: data[9]!,
      };
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (!header || idat.length === 0) return null;
  if (header.colorType !== 0 && header.colorType !== 2) return null;
  if (header.bitDepth !== 8 && header.bitDepth !== 16) return null;
  const data = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of idat) {
    data.set(part, at);
    at += part.length;
  }
  return { ...header, data };
}

/**
 * The matrix that draws a JPEG stored with EXIF orientation `orientation`
 * upright onto a `width` × `height` page: it puts the stored image's corners
 * where the orientation says they are shown.
 */
export function orientedMatrix(orientation: number, width: number, height: number): number[] {
  // Where a corner of the stored image (`x` across, `y` down, each 0 or 1) is
  // shown, as fractions across (u) and down (v) of the shown image.
  const shown = (x: number, y: number): { u: number; v: number } => {
    switch (orientation) {
      case 2:
        return { u: 1 - x, v: y };
      case 3:
        return { u: 1 - x, v: 1 - y };
      case 4:
        return { u: x, v: 1 - y };
      case 5:
        return { u: y, v: x };
      case 6:
        return { u: 1 - y, v: x };
      case 7:
        return { u: 1 - y, v: 1 - x };
      case 8:
        return { u: y, v: 1 - x };
      default:
        return { u: x, v: y };
    }
  };
  const onPage = (x: number, y: number): Point => {
    const { u, v } = shown(x, y);
    return { x: u * width, y: (1 - v) * height };
  };
  const topLeft = onPage(0, 0);
  const topRight = onPage(1, 0);
  const bottomLeft = onPage(0, 1);
  // PDF draws an image into the unit square: (0,0) is its bottom-left corner,
  // (0,1) its top-left, (1,1) its top-right.
  return [
    topRight.x - topLeft.x,
    topRight.y - topLeft.y,
    topLeft.x - bottomLeft.x,
    topLeft.y - bottomLeft.y,
    bottomLeft.x,
    bottomLeft.y,
  ];
}
