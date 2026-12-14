import { PDFDocument, PDFName, type PDFRef } from '@cantoo/pdf-lib';
import {
  NUMBER_RGB,
  type NumberAlign,
  type NumberColor,
  type NumberSize,
} from '@shared/tools/pdf-number';
import type { Size } from '../watermark/layout';
import { OUTLINE_UNITS, pdfPathOperators } from '../watermark/outline';
import { capHeight, layoutLine, letterOutlines, type Line } from './glyphs';

/** Letter size (em) as a share of the page's shorter side: about 8, 10 and 13 points on A4. */
const EM: Record<NumberSize, number> = { small: 0.0135, medium: 0.017, large: 0.022 };
/** From the top or bottom edge to the line, as a share of the shorter side. */
const EDGE = 0.04;
/** From a side edge to the end of a line set left or right, likewise. */
const SIDE = 0.06;

export interface PageLines {
  /** The page as a reader sees it, in points. */
  size: Size;
  /** What its top and bottom lines say; '' for none. */
  header: string;
  footer: string;
}

export interface LineStyle {
  headerAlign: NumberAlign;
  footerAlign: NumberAlign;
  size: NumberSize;
  color: NumberColor;
}

export interface Placed {
  line: Line;
  /** Letter size, in points. */
  em: number;
  /** The line's left end and baseline, in points from the page's top left. */
  x: number;
  baseline: number;
}

/**
 * Where a line goes on a page. Everything scales with the page, so the line
 * looks the same on a slide as on a poster; one too long for the page is set
 * smaller rather than cut.
 */
export function placeLine(
  page: Size,
  text: string,
  edge: 'top' | 'bottom',
  align: NumberAlign,
  size: NumberSize,
): Placed | null {
  const line = layoutLine(text);
  if (line.letters.length === 0 || line.width <= 0) return null;
  const short = Math.min(page.width, page.height);
  const side = short * SIDE;
  const room = page.width - 2 * side;
  if (room <= 0) return null;
  const em = Math.min(short * EM[size], room / line.width);
  const width = line.width * em;
  const x =
    align === 'left'
      ? side
      : align === 'right'
        ? page.width - side - width
        : (page.width - width) / 2;
  const baseline = edge === 'top' ? short * EDGE + capHeight() * em : page.height - short * EDGE;
  return { line, em, x, baseline };
}

const fixed = (value: number, places: number): string => {
  const rounded = Number(value.toFixed(places));
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

/**
 * A PDF with one page for each of `pages`, holding nothing but that page's
 * header and footer, to be laid over it. Each different letter is stored
 * once, however many pages use it.
 */
export async function numberStampPdf(
  pages: readonly PageLines[],
  style: LineStyle,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const context = doc.context;

  const used = new Set<string>();
  for (const page of pages) for (const char of page.header + page.footer) used.add(char);
  const pad = 0.05 * OUTLINE_UNITS;
  const letters = new Map<number, PDFRef>();
  for (const [glyph, outline] of letterOutlines([...used].join(''))) {
    const [left, top, right, bottom] = outline.box;
    letters.set(
      glyph,
      context.register(
        context.flateStream(pdfPathOperators(outline.segments), {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [left - pad, top - pad, right + pad, bottom + pad],
          Resources: {},
        }),
      ),
    );
  }
  const [r, g, b] = NUMBER_RGB[style.color].map((channel) => fixed(channel / 255, 4));

  for (const { size, header, footer } of pages) {
    const page = doc.addPage([size.width, size.height]);
    const placed = [
      placeLine(size, header, 'top', style.headerAlign, style.size),
      placeLine(size, footer, 'bottom', style.footerAlign, style.size),
    ].filter((line): line is Placed => line !== null);

    const names = new Map<number, string>();
    const draws: string[] = [];
    for (const { line, em, x, baseline } of placed) {
      // Outlines have y pointing down; a PDF page's points up.
      const scale = fixed(em / OUTLINE_UNITS, 6);
      const y = fixed(size.height - baseline, 2);
      for (const letter of line.letters) {
        if (!letters.has(letter.glyph)) continue;
        const name = `G${letter.glyph}`;
        names.set(letter.glyph, name);
        draws.push(`q ${scale} 0 0 -${scale} ${fixed(x + letter.x * em, 2)} ${y} cm /${name} Do Q`);
      }
    }
    const content = ['q', `${r} ${g} ${b} rg`, ...draws, 'Q', ''].join('\n');
    page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
    page.node.set(
      PDFName.of('Resources'),
      context.obj({
        XObject: Object.fromEntries([...names].map(([glyph, name]) => [name, letters.get(glyph)!])),
      }),
    );
  }
  return doc.save({ useObjectStreams: false });
}
