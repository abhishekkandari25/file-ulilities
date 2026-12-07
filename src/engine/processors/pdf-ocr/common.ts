import type { Outcome } from '@shared/engine-protocol';
import type { Raster } from '../../lib/pdfium';
import type { GreyImage } from '../../lib/tesseract';

export type Failure = Extract<Outcome, { status: 'failed' }>;

export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const OUT_OF_MEMORY: Failure = {
  status: 'failed',
  code: 'too-large',
  detail: 'Too large to read with the memory available.',
};

export const READER_STOPPED: Failure = {
  status: 'failed',
  code: 'engine-crashed',
  detail: 'The text reader stopped unexpectedly on this file.',
};

/** True when Tesseract found any text at all. */
export const foundText = (text: string): boolean => /\S/u.test(text);

/** An RGB page as greyscale, the way Tesseract reads it best. */
export function toGrey(raster: Raster): GreyImage {
  const { data, width, height } = raster;
  const grey = new Uint8Array(width * height);
  for (let pixel = 0, byte = 0; pixel < grey.length; pixel += 1, byte += 3) {
    // ITU-R BT.601 weights, in integers.
    grey[pixel] = (data[byte]! * 77 + data[byte + 1]! * 150 + data[byte + 2]! * 29) >> 8;
  }
  return { data: grey, width, height };
}

/**
 * Progress for a file read page by page: `start`..`end` of the bar spread
 * over `pages` pages, `fraction` of the way through page `done` (from 0).
 */
export function pageProgress(
  start: number,
  end: number,
  pages: number,
  done: number,
  fraction: number,
): number {
  return start + ((end - start) * (done + Math.min(1, Math.max(0, fraction)))) / Math.max(1, pages);
}
