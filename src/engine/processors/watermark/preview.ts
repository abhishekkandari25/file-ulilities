import type { WatermarkPreview } from '@shared/api';
import { watermarkTextProblem, type WatermarkOptions } from '@shared/tools/watermark';
import { watermarkSvgParts } from './art';
import type { Size } from './layout';
import { num, outlineText } from './outline';

/** A page of a document: A4, portrait, in points. */
const DOCUMENT: Size = { width: 595, height: 842 };
/** A photo: landscape, 3:2. */
const PICTURE: Size = { width: 1500, height: 1000 };

/** Grey bars where a page's text would be: a heading, then paragraphs. */
function documentBackdrop({ width, height }: Size): string {
  const margin = 60;
  const bars: string[] = [
    `<rect x="${margin}" y="${margin}" width="${width * 0.45}" height="16" rx="3" fill="#9ca3af"/>`,
  ];
  let y = margin + 50;
  let line = 0;
  while (y < height - margin) {
    // Every fifth line ends a paragraph: shorter, then a gap.
    const end = line % 5 === 4;
    const length = end ? 0.55 : 0.92 - (line % 3) * 0.04;
    bars.push(
      `<rect x="${margin}" y="${y}" width="${num((width - 2 * margin) * length)}" height="7" rx="3" fill="#d1d5db"/>`,
    );
    y += end ? 34 : 17;
    line += 1;
  }
  return `<rect width="${width}" height="${height}" fill="#ffffff"/>${bars.join('')}`;
}

/** A plain scene: sky over hills, light and dark enough for every colour to show on part of it. */
function pictureBackdrop({ width, height }: Size): string {
  return (
    '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#7fb3d5"/><stop offset="1" stop-color="#d6eaf8"/></linearGradient>' +
    '<linearGradient id="hill" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#52734d"/><stop offset="1" stop-color="#2d4a2b"/></linearGradient></defs>' +
    `<rect width="${width}" height="${height}" fill="url(#sky)"/>` +
    `<path d="M0 ${height * 0.62} C ${width * 0.25} ${height * 0.48} ${width * 0.45} ${height * 0.7} ${width * 0.7} ${height * 0.56} S ${width} ${height * 0.5} ${width} ${height * 0.55} L ${width} ${height} L 0 ${height} Z" fill="url(#hill)"/>`
  );
}

function page(size: Size, backdrop: string, defs: string, layer: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"` +
    ` width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">` +
    `${backdrop}<defs>${defs}</defs>${layer}</svg>`
  );
}

/**
 * The watermark on a sample document page and a sample photo, as SVG
 * documents, laid out by the same code that draws it on the files. Null when
 * the text cannot be drawn.
 */
export function watermarkPreview(options: WatermarkOptions): WatermarkPreview | null {
  if (watermarkTextProblem(options.text) !== null) return null;
  const outline = outlineText(options.text);
  if (outline.width <= 0 || outline.height <= 0) return null;

  const onDocument = watermarkSvgParts(DOCUMENT, outline, options);
  const onPicture = watermarkSvgParts(PICTURE, outline, options);
  return {
    document: page(DOCUMENT, documentBackdrop(DOCUMENT), onDocument.defs, onDocument.layer),
    picture: page(PICTURE, pictureBackdrop(PICTURE), onPicture.defs, onPicture.layer),
  };
}
