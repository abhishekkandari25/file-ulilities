import { readFileSync } from 'node:fs';
import { parse, type Font, type PathCommand } from 'opentype.js';
import { normalizeWatermarkText } from '@shared/tools/watermark';
import fontFile from '../../../../resources/fonts/NotoSans-Bold.ttf?asset';

/** One piece of an outline: a move, a straight line, a cubic curve, or a close. */
export type Segment =
  | { op: 'M' | 'L'; to: readonly [number, number] }
  | {
      op: 'C';
      c1: readonly [number, number];
      c2: readonly [number, number];
      to: readonly [number, number];
    }
  | { op: 'Z' };

/**
 * A line of text as filled shapes. Drawn as outlines rather than as text, a
 * watermark looks the same in every program, needs no font inside the file,
 * and stays out of the way when the page's own text is selected or searched.
 */
export interface TextOutline {
  /**
   * In thousandths of an em, y pointing down, with the middle of the ink at
   * (0, 0). Curves are cubic only, as PDF has no other kind.
   */
  segments: Segment[];
  /** Size of the ink, in ems. */
  width: number;
  height: number;
}

/** Outline units per em. */
export const OUTLINE_UNITS = 1000;

let font: Font | null = null;

/** The one font text is drawn in: the watermark's, and the page numbers'. */
export function watermarkFont(): Font {
  if (!font) {
    const bytes = readFileSync(fontFile);
    font = parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  }
  return font;
}

/** A font's path as segments, its quadratic curves turned into cubic ones. */
export function pathSegments(commands: readonly PathCommand[]): Segment[] {
  const raw: Segment[] = [];
  let current: readonly [number, number] = [0, 0];
  let start: readonly [number, number] = [0, 0];
  for (const command of commands) {
    switch (command.type) {
      case 'M':
        current = start = [command.x, command.y];
        raw.push({ op: 'M', to: current });
        break;
      case 'L':
        current = [command.x, command.y];
        raw.push({ op: 'L', to: current });
        break;
      case 'Q': {
        // The same curve as a cubic: each control point two thirds of the
        // way from an end towards the quadratic one.
        const to = [command.x, command.y] as const;
        raw.push({
          op: 'C',
          c1: [
            current[0] + (2 / 3) * (command.x1 - current[0]),
            current[1] + (2 / 3) * (command.y1 - current[1]),
          ],
          c2: [to[0] + (2 / 3) * (command.x1 - to[0]), to[1] + (2 / 3) * (command.y1 - to[1])],
          to,
        });
        current = to;
        break;
      }
      case 'C':
        current = [command.x, command.y];
        raw.push({
          op: 'C',
          c1: [command.x1, command.y1],
          c2: [command.x2, command.y2],
          to: current,
        });
        break;
      case 'Z':
        current = start;
        raw.push({ op: 'Z' });
        break;
    }
  }
  return raw;
}

/** The outline of `text` in the watermark font. Empty ink gives a zero size. */
export function outlineText(text: string): TextOutline {
  const path = watermarkFont().getPath(normalizeWatermarkText(text), 0, 0, OUTLINE_UNITS);
  const raw = pathSegments(path.commands);

  // The ink's bounds. Control points can lie outside a curve, so they are
  // left out: on-curve points bound a glyph outline closely enough here.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const segment of raw) {
    if (segment.op === 'Z') continue;
    const [x, y] = segment.to;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return { segments: [], width: 0, height: 0 };

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const move = ([x, y]: readonly [number, number]) => [x - cx, y - cy] as const;
  const segments = raw.map((segment): Segment => {
    switch (segment.op) {
      case 'Z':
        return segment;
      case 'C':
        return { op: 'C', c1: move(segment.c1), c2: move(segment.c2), to: move(segment.to) };
      default:
        return { op: segment.op, to: move(segment.to) };
    }
  });
  return {
    segments,
    width: (maxX - minX) / OUTLINE_UNITS,
    height: (maxY - minY) / OUTLINE_UNITS,
  };
}

/** A number as short as it can be written at a tenth of a unit. */
export function num(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** The outline as SVG path data. */
export function svgPathData(segments: readonly Segment[]): string {
  return segments
    .map((segment) => {
      switch (segment.op) {
        case 'Z':
          return 'Z';
        case 'C':
          return `C${[...segment.c1, ...segment.c2, ...segment.to].map(num).join(' ')}`;
        default:
          return `${segment.op}${num(segment.to[0])} ${num(segment.to[1])}`;
      }
    })
    .join('');
}

/** The outline as PDF path operators, filled with the nonzero rule as fonts are. */
export function pdfPathOperators(segments: readonly Segment[]): string {
  const lines = segments.map((segment) => {
    switch (segment.op) {
      case 'Z':
        return 'h';
      case 'C':
        return `${[...segment.c1, ...segment.c2, ...segment.to].map(num).join(' ')} c`;
      case 'M':
        return `${num(segment.to[0])} ${num(segment.to[1])} m`;
      case 'L':
        return `${num(segment.to[0])} ${num(segment.to[1])} l`;
    }
  });
  return `${lines.join('\n')}\nf\n`;
}
