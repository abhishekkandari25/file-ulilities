import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { WATERMARK_ALPHA, WATERMARK_RGB, type WatermarkOptions } from '@shared/tools/watermark';
import { compose, layoutWatermark, type Matrix, type Size } from './layout';
import { num, OUTLINE_UNITS, pdfPathOperators, svgPathData, type TextOutline } from './outline';

/** Outline units to ems. */
const FROM_UNITS: Matrix = [1 / OUTLINE_UNITS, 0, 0, 1 / OUTLINE_UNITS, 0, 0];

/** A matrix entry, precise enough for a scale of a few thousandths. */
const entry = (value: number): string => {
  const rounded = Number(value.toFixed(6));
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const matrixText = (matrix: Matrix): string => matrix.map(entry).join(' ');

/** Placements on this page, mapping outline units (not ems) onto it. */
function placementsFor(page: Size, outline: TextOutline, options: WatermarkOptions): Matrix[] {
  return layoutWatermark(page, outline, options.position, options.size).map((placement) =>
    compose(placement, FROM_UNITS),
  );
}

/**
 * The watermark as SVG elements for a page of this size: a definition of the
 * outline and the uses of it. `id` must be unique within the document.
 */
export function watermarkSvgParts(
  page: Size,
  outline: TextOutline,
  options: WatermarkOptions,
  id = 'watermark',
): { defs: string; layer: string } {
  const [r, g, b] = WATERMARK_RGB[options.color];
  const uses = placementsFor(page, outline, options)
    .map((matrix) => `<use xlink:href="#${id}" transform="matrix(${matrixText(matrix)})"/>`)
    .join('');
  return {
    defs: `<path id="${id}" d="${svgPathData(outline.segments)}"/>`,
    layer: `<g fill="rgb(${r},${g},${b})" fill-opacity="${WATERMARK_ALPHA[options.opacity]}">${uses}</g>`,
  };
}

/** A transparent picture of the watermark alone, as big as the page. */
export function watermarkSvg(page: Size, outline: TextOutline, options: WatermarkOptions): string {
  const { defs, layer } = watermarkSvgParts(page, outline, options);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"` +
    ` width="${num(page.width)}" height="${num(page.height)}"` +
    ` viewBox="0 0 ${num(page.width)} ${num(page.height)}">` +
    `<defs>${defs}</defs>${layer}</svg>`
  );
}

/**
 * A PDF with one page per page size, each holding nothing but the watermark,
 * to be laid over the pages of that size. The outline is stored once and
 * drawn wherever it goes, so a repeated watermark stays small.
 */
export async function watermarkStampPdf(
  sizes: readonly Size[],
  outline: TextOutline,
  options: WatermarkOptions,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const context = doc.context;
  const pad = 0.1 * OUTLINE_UNITS;
  const halfW = (outline.width * OUTLINE_UNITS) / 2 + pad;
  const halfH = (outline.height * OUTLINE_UNITS) / 2 + pad;
  const text = context.register(
    context.flateStream(pdfPathOperators(outline.segments), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [-halfW, -halfH, halfW, halfH],
      Resources: {},
    }),
  );
  const alpha = WATERMARK_ALPHA[options.opacity];
  const look = context.register(context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha }));
  const [r, g, b] = WATERMARK_RGB[options.color].map((channel) => entry(channel / 255));

  for (const size of sizes) {
    const page = doc.addPage([size.width, size.height]);
    // Placements are worked out with y pointing down; PDF's points up.
    const flip: Matrix = [1, 0, 0, -1, 0, size.height];
    const draws = placementsFor(size, outline, options).map(
      (matrix) => `q ${matrixText(compose(flip, matrix))} cm /Wm Do Q`,
    );
    const content = ['q', '/Wa gs', `${r} ${g} ${b} rg`, ...draws, 'Q', ''].join('\n');
    page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
    page.node.set(
      PDFName.of('Resources'),
      context.obj({ XObject: { Wm: text }, ExtGState: { Wa: look } }),
    );
  }
  return doc.save({ useObjectStreams: false });
}
