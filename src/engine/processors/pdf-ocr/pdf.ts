import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from '@cantoo/pdf-lib';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { partialPathFor } from '@shared/output-rules';
import { hasText, MAX_OCR_INPUT_BYTES, MAX_OCR_PAGES, ocrRenderSize } from '@shared/tools/pdf-ocr';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { openPdf, pdfiumAvailable, type PdfDocument } from '../../lib/pdfium';
import { OcrEngine, type OcrSetup } from '../../lib/tesseract';
import { DAMAGED, ENGINE_MISSING } from '../pdf-pages/qpdf';
import { count, foundText, pageProgress, toGrey, type Failure } from './common';
import { TextLayerWriter } from './text-layer';

/** The part of the bar spent reading pages; the rest is opening and writing. */
const READ_START = 0.03;
const READ_END = 0.95;

const CANNOT_ADD: Failure = {
  status: 'failed',
  code: 'read-error',
  detail: 'This PDF is put together in a way this tool cannot add text to.',
};

/**
 * Adds an invisible text layer to every page of a PDF that has no text yet,
 * read from an image of the page. The pages themselves are not changed: the
 * text goes on top, in an update appended to the file, so the output is the
 * original plus a little.
 */
export async function ocrPdf(task: SingleTask, ctx: JobContext, setup: OcrSetup): Promise<Outcome> {
  if (!(await pdfiumAvailable())) return ENGINE_MISSING;
  const opened = await openPdf(task.inputPath, {
    maxBytes: MAX_OCR_INPUT_BYTES,
    signal: ctx.signal,
  });
  switch (opened.kind) {
    case 'locked':
      return {
        status: 'skipped',
        code: 'password-protected',
        detail: 'Has a password. Unlock it first.',
      };
    case 'unsupported':
      return {
        status: 'failed',
        code: 'unsupported',
        detail: 'It is protected in a way this tool cannot open.',
      };
    case 'unreadable':
      return DAMAGED;
    case 'too-large':
      return {
        status: 'skipped',
        code: 'too-large',
        detail: `It is ${formatBytes(opened.bytes)}. This tool reads PDFs up to ${formatBytes(MAX_OCR_INPUT_BYTES)}.`,
      };
    case 'ok':
      try {
        return await addText(opened.doc, task, ctx, setup);
      } finally {
        opened.doc.close();
      }
  }
}

async function addText(
  doc: PdfDocument,
  task: SingleTask,
  ctx: JobContext,
  setup: OcrSetup,
): Promise<Outcome> {
  // Any protection, even one that lets it open without a password, would
  // have to be applied again to what is added, which this tool cannot do.
  if (doc.encrypted) {
    return {
      status: 'skipped',
      code: 'restricted',
      detail: 'Is protected against changes. Unlock it first.',
    };
  }
  const total = doc.pageCount;
  if (total <= 0) return { status: 'failed', code: 'read-error', detail: 'It has no pages.' };
  if (total > MAX_OCR_PAGES) {
    return {
      status: 'skipped',
      code: 'too-large',
      detail: `It has ${count(total, 'page')}. This tool reads up to ${MAX_OCR_PAGES.toLocaleString('en-US')} pages at a time.`,
    };
  }

  // Pages that already have text are left as they are.
  const todo: number[] = [];
  for (let index = 0; index < total; index += 1) {
    throwIfAborted(ctx.signal);
    const text = doc.pageText(index);
    if (text === null) {
      return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
    }
    if (!hasText(text)) todo.push(index);
  }
  if (todo.length === 0) {
    return {
      status: 'skipped',
      code: 'already-searchable',
      detail:
        total === 1
          ? 'Already searchable: the page has text.'
          : 'Already searchable: every page has text.',
    };
  }
  ctx.progress(task.jobId, 0.01);

  const bytes = await readFile(task.inputPath);
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { forIncrementalUpdate: true, updateMetadata: false });
  } catch {
    return CANNOT_ADD;
  }
  if (pdf.getPageCount() !== total) return CANNOT_ADD;
  if (isSigned(pdf)) {
    return {
      status: 'skipped',
      code: 'signed',
      detail: 'Is digitally signed, and adding text would break the signature.',
    };
  }
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, READ_START);

  const writer = new TextLayerWriter(pdf);
  const engine = await OcrEngine.start(setup, ctx.signal);
  const added: number[] = [];
  try {
    for (const [done, index] of todo.entries()) {
      throwIfAborted(ctx.signal);
      const points = doc.pageSize(index);
      if (!points) {
        return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
      }
      const size = ocrRenderSize(points.width, points.height, userUnitOf(pdf, index));
      const raster = doc.renderPage(index, size);
      if (!raster) {
        return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
      }
      const grey = toGrey(raster);
      const read = await engine.read(grey, size.dpi, (fraction) =>
        ctx.progress(task.jobId, pageProgress(READ_START, READ_END, todo.length, done, fraction)),
      );
      if (foundText(read.text)) {
        const corners = doc.devicePointsToPage(index, size, [
          { x: 0, y: 0 },
          { x: size.width, y: 0 },
          { x: 0, y: size.height },
        ]);
        if (!corners || corners.length !== 3) {
          return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
        }
        await writer.add(index, read.pdf, {
          topLeft: corners[0]!,
          topRight: corners[1]!,
          bottomLeft: corners[2]!,
        });
        added.push(index);
      }
      ctx.progress(task.jobId, pageProgress(READ_START, READ_END, todo.length, done, 1));
    }
  } finally {
    await engine.stop();
  }
  throwIfAborted(ctx.signal);

  const hadText = total - todo.length;
  const blank = todo.length - added.length;
  if (added.length === 0) {
    return {
      status: 'skipped',
      code: 'no-text',
      detail:
        hadText > 0
          ? `No text was found on the ${count(todo.length, 'page')} without it.`
          : todo.length === 1
            ? 'No text was found on the page.'
            : 'No text was found on any page.',
    };
  }

  const outputBytes = await write(pdf, bytes, task.outputPath, total, added[0]!);
  ctx.progress(task.jobId, 1);
  return { status: 'done', outputBytes, detail: summary(total, added.length, hadText, blank) };
}

/** "Added text to 8 of 10 pages; 2 already had text." */
export function summary(total: number, added: number, hadText: number, blank: number): string {
  if (added === total) {
    return total === 1 ? 'Added text to the page.' : `Added text to all ${count(total, 'page')}.`;
  }
  const notes: string[] = [];
  if (hadText > 0) notes.push(`${hadText.toLocaleString('en-US')} already had text`);
  if (blank > 0) notes.push(`no text was found on ${blank.toLocaleString('en-US')}`);
  return `Added text to ${added.toLocaleString('en-US')} of ${count(total, 'page')}; ${notes.join(', and ')}.`;
}

/**
 * Writes the original file with the text appended as an update, and checks
 * that the result opens with the text in it. Should a reader not take the
 * update (a file whose cross-reference table had to be rebuilt to open, say),
 * the whole file is written afresh instead.
 */
async function write(
  pdf: PDFDocument,
  original: Uint8Array,
  outputPath: string,
  pages: number,
  sample: number,
): Promise<number> {
  await mkdir(dirname(outputPath), { recursive: true });
  const partial = partialPathFor(outputPath);
  try {
    const increment = await pdf.saveIncremental(pdf.context.snapshot!, {
      useObjectStreams: !endsWithXrefTable(original),
    });
    await writeParts(partial, [original, increment]);
    if (!(await readsBack(partial, pages, sample))) {
      const whole = await pdf.save({ rewrite: true });
      await writeParts(partial, [whole]);
      if (!(await readsBack(partial, pages, sample))) {
        throw new Error('The PDF written could not be read back.');
      }
    }
    await rename(partial, outputPath);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
  return (await stat(outputPath)).size;
}

async function writeParts(path: string, parts: readonly Uint8Array[]): Promise<void> {
  const file = await open(path, 'w');
  try {
    for (const part of parts) await file.write(part);
  } finally {
    await file.close();
  }
}

/** The written file opens, has every page, and its first page given text has text. */
async function readsBack(path: string, pages: number, sample: number): Promise<boolean> {
  const opened = await openPdf(path, { maxBytes: Number.MAX_SAFE_INTEGER });
  if (opened.kind !== 'ok') return false;
  try {
    if (opened.doc.pageCount !== pages) return false;
    const text = opened.doc.pageText(sample);
    return text !== null && foundText(text);
  } finally {
    opened.doc.close();
  }
}

/**
 * Whether the file's last cross-reference section is a classic table (rather
 * than a stream): the update then uses one too, for older readers' sake.
 */
function endsWithXrefTable(bytes: Uint8Array): boolean {
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString('latin1');
  const match = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail) ?? /startxref\s+(\d+)/.exec(tail);
  if (!match) return false;
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + 4 > bytes.length) return false;
  return Buffer.from(bytes.subarray(offset, offset + 4)).toString('latin1') === 'xref';
}

/** The page's user unit: how many 1/72 inch one unit of its space is. */
function userUnitOf(pdf: PDFDocument, index: number): number {
  const unit = pdf.getPage(index).node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber);
  return unit?.asNumber() ?? 1;
}

/** True when a signature field of the form has been signed. */
function isSigned(pdf: PDFDocument): boolean {
  const form = pdf.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = form?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields) return false;
  const seen = new Set<PDFDict>();
  const visit = (array: PDFArray, inheritedSig: boolean, depth: number): boolean => {
    if (depth > 32) return false;
    for (let index = 0; index < array.size(); index += 1) {
      const field = array.lookupMaybe(index, PDFDict);
      if (!field || seen.has(field) || seen.size > 20_000) continue;
      seen.add(field);
      const type = field.lookupMaybe(PDFName.of('FT'), PDFName);
      const sig = type ? type === PDFName.of('Sig') : inheritedSig;
      if (sig && field.has(PDFName.of('V'))) return true;
      const kids = field.lookupMaybe(PDFName.of('Kids'), PDFArray);
      if (kids && visit(kids, sig, depth + 1)) return true;
    }
    return false;
  };
  return visit(fields, false, 0);
}
