import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from '@cantoo/pdf-lib';
import sharp, { type Sharp } from 'sharp';
import { throwIfAborted } from '../../lib/errors';

/** How hard a level works on embedded pictures. */
export interface ImageSettings {
  /** Pictures clearly above this resolution on the page are scaled down to it. */
  dpi: number;
  /** JPEG quality pictures are re-encoded at. */
  quality: number;
}

export interface ImagePassResult {
  /** The rewritten PDF. Its pictures are smaller; everything else is as it was. */
  bytes: Uint8Array;
  pictures: number;
  /** Pictures replaced by a smaller version. */
  shrunk: number;
}

interface Size {
  width: number;
  height: number;
}

const name = (value: string): PDFName => PDFName.of(value);
const KEY = {
  subtype: name('Subtype'),
  filter: name('Filter'),
  decodeParms: name('DecodeParms'),
  colorSpace: name('ColorSpace'),
  bits: name('BitsPerComponent'),
  width: name('Width'),
  height: name('Height'),
  sMask: name('SMask'),
  mask: name('Mask'),
  decode: name('Decode'),
  imageMask: name('ImageMask'),
  xObject: name('XObject'),
  resources: name('Resources'),
  n: name('N'),
};

// Scaling a picture that is only slightly over the target would cost
// sharpness for almost no saving.
const DOWNSCALE_MARGIN = 1.15;
// A replacement must be worth having.
const MIN_SAVING = 0.9;
// Losslessly stored pictures that already pack this well are flat artwork
// (screenshots, diagrams, line drawings). JPEG would smear their edges and
// save little, so they are left exactly as they are.
const FLAT_ARTWORK_RATIO = 0.2;

function numberOf(dict: PDFDict, key: PDFName): number | undefined {
  const value = dict.lookup(key);
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

/**
 * How many colour channels a picture has, for the colour spaces this pass can
 * safely re-encode: grey and RGB, plain or described by an ICC profile.
 * Everything else (CMYK, palettes, spot colours, Lab…) returns undefined and
 * the picture is left alone.
 */
function channelsOf(dict: PDFDict): 1 | 3 | undefined {
  const space = dict.lookup(KEY.colorSpace);
  if (space === name('DeviceGray') || space === name('CalGray')) return 1;
  if (space === name('DeviceRGB') || space === name('CalRGB')) return 3;
  if (space instanceof PDFArray && space.size() >= 2) {
    const family = space.lookup(0);
    if (family === name('CalGray')) return 1;
    if (family === name('CalRGB')) return 3;
    if (family === name('ICCBased')) {
      const profile = space.lookup(1);
      const n = profile instanceof PDFStream ? numberOf(profile.dict, KEY.n) : undefined;
      if (n === 1 || n === 3) return n;
    }
  }
  return undefined;
}

/** The single filter a stream uses, or undefined for none or a chain of several. */
function filterOf(dict: PDFDict): string | undefined {
  const filter = dict.lookup(KEY.filter);
  if (filter instanceof PDFName) return filter.decodeText();
  if (filter instanceof PDFArray && filter.size() === 1) {
    const only = filter.lookup(0);
    if (only instanceof PDFName) return only.decodeText();
  }
  return undefined;
}

/** Undoes the row prediction PNG-style and TIFF-style encoders apply before deflating. */
function unpredict(data: Buffer, dict: PDFDict, size: Size, channels: number): Buffer | undefined {
  let parms = dict.lookup(KEY.decodeParms);
  if (parms instanceof PDFArray) parms = parms.size() === 1 ? parms.lookup(0) : undefined;
  const predictor = parms instanceof PDFDict ? (numberOf(parms, name('Predictor')) ?? 1) : 1;
  const rowBytes = size.width * channels;

  if (predictor === 1) return data.length >= rowBytes * size.height ? data : undefined;

  if (parms instanceof PDFDict) {
    const colors = numberOf(parms, name('Colors')) ?? 1;
    const bits = numberOf(parms, name('BitsPerComponent')) ?? 8;
    const columns = numberOf(parms, name('Columns')) ?? 1;
    if (colors !== channels || bits !== 8 || columns !== size.width) return undefined;
  }

  if (predictor === 2) {
    if (data.length < rowBytes * size.height) return undefined;
    const out = Buffer.from(data.subarray(0, rowBytes * size.height));
    for (let row = 0; row < size.height; row += 1) {
      const start = row * rowBytes;
      for (let i = channels; i < rowBytes; i += 1) {
        out[start + i] = (out[start + i]! + out[start + i - channels]!) & 0xff;
      }
    }
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
    if (data.length < (rowBytes + 1) * size.height) return undefined;
    const out = Buffer.alloc(rowBytes * size.height);
    for (let row = 0; row < size.height; row += 1) {
      const type = data[row * (rowBytes + 1)]!;
      const src = row * (rowBytes + 1) + 1;
      const dst = row * rowBytes;
      for (let i = 0; i < rowBytes; i += 1) {
        const left = i >= channels ? out[dst + i - channels]! : 0;
        const up = row > 0 ? out[dst + i - rowBytes]! : 0;
        const upLeft = row > 0 && i >= channels ? out[dst + i - rowBytes - channels]! : 0;
        let predicted: number;
        switch (type) {
          case 0:
            predicted = 0;
            break;
          case 1:
            predicted = left;
            break;
          case 2:
            predicted = up;
            break;
          case 3:
            predicted = (left + up) >> 1;
            break;
          case 4: {
            const p = left + up - upLeft;
            const pa = Math.abs(p - left);
            const pb = Math.abs(p - up);
            const pc = Math.abs(p - upLeft);
            predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
            break;
          }
          default:
            return undefined;
        }
        out[dst + i] = (data[src + i]! + predicted) & 0xff;
      }
    }
    return out;
  }
  return undefined;
}

/**
 * For each picture, the largest page it appears on. Found by following every
 * page's resources (and the forms nested in them), not by reading drawing
 * instructions, so it cannot tell how large a picture is actually drawn. It
 * is therefore assumed to fill its page, which can only under-estimate how
 * much it could be scaled down: this pass may leave savings on the table but
 * never makes a picture coarser than the level promises.
 */
function pagesOfPictures(doc: PDFDocument): Map<PDFRef, Size> {
  const found = new Map<PDFRef, Size>();

  const visit = (resources: unknown, page: Size, seen: Set<PDFRef>): void => {
    if (!(resources instanceof PDFDict)) return;
    const xObjects = resources.lookup(KEY.xObject);
    if (!(xObjects instanceof PDFDict)) return;
    for (const [, value] of xObjects.entries()) {
      if (!(value instanceof PDFRef) || seen.has(value)) continue;
      const target = doc.context.lookup(value);
      if (!(target instanceof PDFStream)) continue;
      const subtype = target.dict.lookup(KEY.subtype);
      if (subtype === name('Image')) {
        const known = found.get(value);
        found.set(value, {
          width: Math.max(known?.width ?? 0, page.width),
          height: Math.max(known?.height ?? 0, page.height),
        });
      } else if (subtype === name('Form')) {
        seen.add(value);
        visit(target.dict.lookup(KEY.resources), page, seen);
      }
    }
  };

  for (const page of doc.getPages()) {
    visit(page.node.Resources(), page.getSize(), new Set());
  }
  return found;
}

/** The factor (≤ 1) to scale a picture by so that it is no finer than `dpi` on its page. */
function scaleFor(picture: Size, page: Size | undefined, dpi: number): number {
  if (!page || page.width <= 0 || page.height <= 0) return 1;
  const inchesWide = page.width / 72;
  const inchesHigh = page.height / 72;
  // Lowest resolution it could have, upright or turned, if it filled the page.
  const resolution = Math.min(
    Math.max(picture.width / inchesWide, picture.height / inchesHigh),
    Math.max(picture.width / inchesHigh, picture.height / inchesWide),
  );
  return resolution > dpi * DOWNSCALE_MARGIN ? dpi / resolution : 1;
}

/** Re-encodes one picture. Returns the new stream bytes and size, or undefined to leave it alone. */
async function shrink(
  stream: PDFRawStream,
  page: Size | undefined,
  settings: ImageSettings,
): Promise<{ bytes: Buffer; size: Size } | undefined> {
  const { dict } = stream;
  const size = { width: numberOf(dict, KEY.width) ?? 0, height: numberOf(dict, KEY.height) ?? 0 };
  const channels = channelsOf(dict);
  const filter = filterOf(dict);

  // Anything whose samples mean something other than "8-bit grey or RGB,
  // top to bottom" is left exactly as it is: stencils, colour-key and
  // explicit masks, inverted or remapped values, deep or shallow samples.
  if (
    !channels ||
    size.width < 1 ||
    size.height < 1 ||
    numberOf(dict, KEY.bits) !== 8 ||
    dict.has(KEY.imageMask) ||
    dict.has(KEY.mask) ||
    dict.has(KEY.decode)
  ) {
    return undefined;
  }

  const original = Buffer.from(stream.contents);
  let image: Sharp;

  if (filter === 'DCTDecode') {
    // The PDF's own ColorSpace entry says what the numbers mean, so any
    // profile inside the JPEG must not be applied.
    const meta = await sharp(original, { failOn: 'error', ignoreIcc: true }).metadata();
    if (meta.channels !== channels || meta.width !== size.width || meta.height !== size.height) {
      return undefined; // CMYK, or a header that disagrees with the PDF
    }
    image = sharp(original, { failOn: 'error', ignoreIcc: true });
  } else if (filter === 'FlateDecode') {
    const inflated = inflateSync(original);
    const samples = unpredict(inflated, dict, size, channels);
    if (!samples) return undefined;
    const rawBytes = size.width * size.height * channels;
    if (original.length < rawBytes * FLAT_ARTWORK_RATIO) return undefined;
    image = sharp(samples.subarray(0, rawBytes), { raw: { ...size, channels } });
  } else {
    return undefined;
  }

  const scale = scaleFor(size, page, settings.dpi);
  const target =
    scale < 1
      ? {
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        }
      : size;
  if (scale < 1) image = image.resize(target.width, target.height, { fit: 'fill' });

  // sharp writes grey input as three channels unless told otherwise, which
  // would no longer match the PDF's grey ColorSpace entry.
  if (channels === 1) image = image.toColourspace('b-w');

  const encoded = await image
    .jpeg({ quality: settings.quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  // The channel count must survive, or the unchanged ColorSpace entry would lie.
  if (encoded.info.channels !== channels) return undefined;
  if (encoded.data.length >= original.length * MIN_SAVING) return undefined;
  return { bytes: encoded.data, size: target };
}

/**
 * Scales down and re-encodes the pictures inside a PDF. Text, vector
 * drawings, fonts, forms and structure are not touched.
 *
 * Throws if the file cannot be parsed; the caller falls back to a lossless
 * re-pack in that case.
 */
export async function shrinkPictures(
  input: Uint8Array,
  settings: ImageSettings,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<ImagePassResult> {
  const doc = await PDFDocument.load(input, { updateMetadata: false });
  const pages = pagesOfPictures(doc);

  // A soft mask is itself stored as a picture. JPEG artefacts in a mask show
  // up as halos around whatever it masks, so masks are never re-encoded.
  const masks = new Set<PDFRef>();
  const pictures: Array<[PDFRef, PDFRawStream]> = [];
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.dict.lookup(KEY.subtype) !== name('Image')) continue;
    pictures.push([ref, object]);
    const mask = object.dict.get(KEY.sMask);
    if (mask instanceof PDFRef) masks.add(mask);
  }

  let shrunk = 0;
  for (const [index, [ref, stream]] of pictures.entries()) {
    throwIfAborted(signal);
    onProgress(index / pictures.length);
    if (masks.has(ref)) continue;

    let replacement: Awaited<ReturnType<typeof shrink>>;
    try {
      replacement = await shrink(stream, pages.get(ref), settings);
    } catch {
      continue; // A picture that cannot be decoded is left as it was.
    }
    if (!replacement) continue;

    const dict = stream.dict.clone(doc.context);
    dict.set(KEY.filter, name('DCTDecode'));
    dict.delete(KEY.decodeParms);
    dict.set(KEY.width, PDFNumber.of(replacement.size.width));
    dict.set(KEY.height, PDFNumber.of(replacement.size.height));
    doc.context.assign(ref, PDFRawStream.of(dict, replacement.bytes));
    shrunk += 1;
  }

  throwIfAborted(signal);
  const bytes = await doc.save({
    useObjectStreams: true,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
  return { bytes, pictures: pictures.length, shrunk };
}
