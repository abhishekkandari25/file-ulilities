import { normalizeWatermarkText } from '@shared/tools/watermark';
import { OUTLINE_UNITS, pathSegments, watermarkFont, type Segment } from '../watermark/outline';

// A page number changes from page to page, so its letters are kept one by
// one: each letter's outline is stored in the file once and placed wherever
// it is needed, and a thousand pages of numbers add next to nothing.

export interface Letter {
  /** The letter's number in the font: what tells one stored outline from another. */
  glyph: number;
  /** Where it starts along the line, in ems from the line's left end. */
  x: number;
}

export interface Line {
  letters: Letter[];
  /** From the first letter's start to the last one's end, in ems. */
  width: number;
}

/** A capital's height in ems, for standing a line a set distance below an edge. */
export function capHeight(): number {
  const font = watermarkFont();
  const stated = font.tables.os2?.sCapHeight;
  return stated && stated > 0 ? stated / font.unitsPerEm : 0.714;
}

/** `text` set on one line, letter by letter. Spaces move along and draw nothing. */
export function layoutLine(text: string): Line {
  const font = watermarkFont();
  const letters: Letter[] = [];
  let x = 0;
  for (const char of normalizeWatermarkText(text)) {
    const glyph = font.charToGlyph(char);
    if (!/\s/u.test(char)) letters.push({ glyph: glyph.index, x });
    x += (glyph.advanceWidth ?? 0) / font.unitsPerEm;
  }
  return { letters, width: x };
}

export interface LetterOutline {
  /** In outline units, y pointing down, the baseline at 0 and the start at x = 0. */
  segments: Segment[];
  /** The box around the ink, same units: left, top, right, bottom. */
  box: readonly [number, number, number, number];
}

/** The outline of each different letter in `text`, by its number in the font. */
export function letterOutlines(text: string): Map<number, LetterOutline> {
  const font = watermarkFont();
  const outlines = new Map<number, LetterOutline>();
  for (const char of normalizeWatermarkText(text)) {
    if (/\s/u.test(char)) continue;
    const glyph = font.charToGlyph(char);
    if (outlines.has(glyph.index)) continue;
    const segments = pathSegments(glyph.getPath(0, 0, OUTLINE_UNITS).commands);
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const segment of segments) {
      if (segment.op === 'Z') continue;
      // Control points are counted too: a box that is a little large costs nothing.
      const points = segment.op === 'C' ? [segment.c1, segment.c2, segment.to] : [segment.to];
      for (const [px, py] of points) {
        left = Math.min(left, px);
        right = Math.max(right, px);
        top = Math.min(top, py);
        bottom = Math.max(bottom, py);
      }
    }
    if (!Number.isFinite(left)) continue;
    outlines.set(glyph.index, { segments, box: [left, top, right, bottom] });
  }
  return outlines;
}
