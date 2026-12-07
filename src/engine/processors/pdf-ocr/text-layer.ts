import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  PDFRawStream,
  type PDFContext,
  type PDFObject,
  type PDFRef,
} from '@cantoo/pdf-lib';

// Adds the text Tesseract read on a page to that page, as an invisible layer.
//
// Tesseract gives each page's text as a one-page PDF of its own: the words in
// invisible text (render mode 3), each stretched to the width of the word it
// read, over an image of the size it was given. That page becomes a form
// XObject here, drawn over the real page through a matrix that maps the
// image's corners to where the same pixels are on the page. So the text lies
// over its words whatever the page's crop box, offsets or rotation, and the
// page's own content is not touched: it is only wrapped in q/Q, so that
// nothing it leaves behind (a transformation, a colour) affects the text.
//
// Tesseract's font (an empty "GlyphLessFont", the same for every page) is
// copied once per document. Its character map is replaced with one that
// follows the PDF rules: Tesseract's maps every code with a single range,
// which some readers reject.

export interface Point {
  x: number;
  y: number;
}

/** Where three corners of the image that was read are, in the page's own space. */
export interface ImageCorners {
  topLeft: Point;
  topRight: Point;
  bottomLeft: Point;
}

/** Codes are Unicode in UTF-16; every code maps to itself. In ranges of 256, as the rules require. */
function identityCMap(): string {
  const ranges: string[] = [];
  for (let high = 0; high < 256; high += 1) {
    const hex = high.toString(16).padStart(2, '0').toUpperCase();
    ranges.push(`<${hex}00> <${hex}FF> <${hex}00>`);
  }
  const blocks: string[] = [];
  for (let start = 0; start < ranges.length; start += 100) {
    const block = ranges.slice(start, start + 100);
    blocks.push(`${block.length} beginbfrange\n${block.join('\n')}\nendbfrange`);
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...blocks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
    '',
  ].join('\n');
}

/** A number for a content stream: short, and never in exponent form. */
function num(value: number): string {
  if (!Number.isFinite(value)) throw new Error('A position could not be worked out.');
  const fixed = value.toFixed(6).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

/** The decoded bytes of a page's content, however it is stored. */
function pageContent(context: PDFContext, contents: PDFObject | undefined): Uint8Array {
  const parts: Uint8Array[] = [];
  const add = (object: PDFObject | undefined): void => {
    const resolved = object ? context.lookup(object) : undefined;
    if (resolved instanceof PDFRawStream) {
      parts.push(decodePDFRawStream(resolved).decode());
      parts.push(new Uint8Array([0x0a]));
    } else if (resolved instanceof PDFArray) {
      for (const item of resolved.asArray()) add(item);
    } else if (resolved !== undefined) {
      throw new Error('The text layer has content of an unexpected kind.');
    }
  };
  add(contents);
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Adds text layers to the pages of one document. */
export class TextLayerWriter {
  /** The fonts copied so far, by the names Tesseract gives them. */
  private readonly fonts = new Map<string, PDFRef>();
  private push: PDFRef | null = null;
  private pop: PDFRef | null = null;
  private added = 0;

  constructor(private readonly doc: PDFDocument) {}

  /**
   * Lays the text of `ocrPdf` (Tesseract's text-only PDF of an image of page
   * `pageIndex`) over that page, the image's corners lying at `corners`.
   */
  async add(pageIndex: number, ocrPdf: Uint8Array, corners: ImageCorners): Promise<void> {
    const ocr = await PDFDocument.load(ocrPdf, { updateMetadata: false });
    const ocrPage = ocr.getPage(0);
    const box = ocrPage.getMediaBox();
    if (!(box.width > 0 && box.height > 0)) throw new Error('The text layer has no size.');
    const content = pageContent(ocr.context, ocrPage.node.get(PDFName.of('Contents')));
    const fontResources = ocrPage.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);

    const page = this.doc.getPage(pageIndex);
    const { context } = this.doc;
    // A document opened for an incremental update tracks every change by
    // searching all its objects for the one changed, which on a large file
    // takes longer than reading the page. The changes here are all to the
    // page and to new objects, so tracking is paused and the page marked once.
    const snapshot = context.snapshot;
    context.snapshot = undefined;
    try {
      const fontRef = fontResources ? this.copyFonts(ocr, fontResources) : null;
      const form = context.register(
        context.flateStream(content, {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [box.x, box.y, box.x + box.width, box.y + box.height],
          Resources: fontRef ? { Font: fontRef } : {},
        }),
      );

      // The image's corners in Tesseract's page (y up): top-left is (x, y + h).
      const { topLeft, topRight, bottomLeft } = corners;
      const a = (topRight.x - topLeft.x) / box.width;
      const b = (topRight.y - topLeft.y) / box.width;
      const c = (topLeft.x - bottomLeft.x) / box.height;
      const d = (topLeft.y - bottomLeft.y) / box.height;
      const e = bottomLeft.x - a * box.x - c * box.y;
      const f = bottomLeft.y - b * box.x - d * box.y;

      const leaf = page.node;
      const resources = PDFDict.withContext(context);
      const own = leaf.Resources();
      if (own) for (const [key, value] of own.entries()) resources.set(key, value);
      const xObjects = PDFDict.withContext(context);
      const ownXObjects = own?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (ownXObjects) for (const [key, value] of ownXObjects.entries()) xObjects.set(key, value);
      let name: PDFName;
      do {
        this.added += 1;
        name = PDFName.of(`OcrText${this.added}`);
      } while (xObjects.has(name));
      xObjects.set(name, form);
      resources.set(PDFName.of('XObject'), xObjects);

      const draw = context.register(
        context.stream(`q ${[a, b, c, d, e, f].map(num).join(' ')} cm ${name.toString()} Do Q\n`),
      );
      const original = leaf.get(PDFName.of('Contents'));
      const resolved = original ? context.lookup(original) : undefined;
      const parts: PDFObject[] =
        resolved instanceof PDFArray ? resolved.asArray() : original ? [original] : [];
      this.push ??= context.register(context.stream('q\n'));
      this.pop ??= context.register(context.stream('\nQ\n'));
      const contents = PDFArray.withContext(context);
      for (const part of [this.push, ...parts, this.pop, draw]) contents.push(part);

      leaf.set(PDFName.of('Resources'), resources);
      leaf.set(PDFName.of('Contents'), contents);
    } finally {
      context.snapshot = snapshot;
    }
    snapshot?.markRefsForSave([page.ref]);
  }

  /** Copies the fonts of a text layer into the document, once. */
  private copyFonts(ocr: PDFDocument, fonts: PDFDict): PDFRef {
    const key = fonts
      .keys()
      .map((name) => name.toString())
      .sort()
      .join(' ');
    const known = this.fonts.get(key);
    if (known) return known;

    for (const [, value] of fonts.entries()) {
      const font = ocr.context.lookupMaybe(value, PDFDict);
      if (font?.has(PDFName.of('ToUnicode'))) {
        font.set(
          PDFName.of('ToUnicode'),
          ocr.context.register(ocr.context.flateStream(identityCMap())),
        );
      }
    }
    const copier = PDFObjectCopier.for(ocr.context, this.doc.context);
    const ref = this.doc.context.register(copier.copy(fonts));
    this.fonts.set(key, ref);
    return ref;
  }
}
