import { EOL } from 'node:os';
import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { ExtractTextOptionsSchema, PAGE_BREAK, tidyPageText } from '@shared/tools/extract-text';
import { hasText, MAX_OCR_INPUT_BYTES, MAX_OCR_PAGES, ocrRenderSize } from '@shared/tools/pdf-ocr';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { openPdf, PdfiumCrash, pdfiumAvailable, type PdfDocument } from '../../lib/pdfium';
import { OcrCrash, OcrEngine, type GreyImage } from '../../lib/tesseract';
import { openSource } from '../images/source';
import {
  count,
  foundText,
  OUT_OF_MEMORY,
  pageProgress,
  READER_STOPPED,
  toGrey,
  type Failure,
} from '../pdf-ocr/common';
import { imagePages, isDecodeError, preparePage, UNREADABLE } from '../pdf-ocr/image';
import { ocrSetup } from '../pdf-ocr/setup';
import { DAMAGED, ENGINE_MISSING } from '../pdf-pages/qpdf';

/** The part of the bar spent on pages; the rest is opening and writing. */
const READ_START = 0.03;
const READ_END = 0.97;

/** Tesseract, started only when the first page that is a picture comes up. */
class Reader {
  private engine: OcrEngine | null = null;

  constructor(
    private readonly languages: readonly string[],
    private readonly ctx: JobContext,
  ) {}

  /** The text read from a picture of a page, or why reading cannot start. */
  async read(
    grey: GreyImage,
    dpi: number,
    onProgress: (fraction: number) => void,
  ): Promise<string | Failure> {
    if (!this.engine) {
      const setup = await ocrSetup(this.languages, this.ctx);
      if ('status' in setup) return setup;
      this.engine = await OcrEngine.start(setup, this.ctx.signal);
    }
    return (await this.engine.read(grey, dpi, onProgress)).text;
  }

  async stop(): Promise<void> {
    await this.engine?.stop();
  }
}

/** What was found in a file, page by page. */
interface Found {
  /** Each page's text, '' for a page with none. */
  pages: string[];
  /** How many of them were pictures, read by Tesseract. */
  read: number;
}

const isOutcome = (value: Found | Outcome): value is Outcome => 'status' in value;

/** How many characters that are not spaces a text has. */
const inkOf = (text: string): number => text.replace(/\s/gu, '').length;

async function pdfText(
  doc: PdfDocument,
  task: SingleTask,
  ctx: JobContext,
  reader: Reader,
): Promise<Found | Outcome> {
  // A text file keeps no limits, so a PDF that limits copying is left to Unlock.
  if (doc.encrypted && !doc.canPrintAndCopy) {
    return {
      status: 'skipped',
      code: 'restricted',
      detail:
        'Printing or copying is limited, and a text file would not keep that. Unlock it first.',
    };
  }
  const total = doc.pageCount;
  if (total <= 0) return { status: 'failed', code: 'read-error', detail: 'It has no pages.' };

  // The text the pages have comes first: it costs next to nothing.
  const pages: string[] = [];
  const scans: number[] = [];
  for (let index = 0; index < total; index += 1) {
    throwIfAborted(ctx.signal);
    const text = doc.pageText(index);
    if (text === null) {
      return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
    }
    pages.push(text);
    if (!hasText(text)) scans.push(index);
  }
  if (scans.length > MAX_OCR_PAGES) {
    return {
      status: 'skipped',
      code: 'too-large',
      detail: `${count(scans.length, 'page')} of it are pictures of text. This tool reads up to ${MAX_OCR_PAGES.toLocaleString('en-US')} of those at a time.`,
    };
  }
  ctx.progress(task.jobId, READ_START);

  // Then the pages that are pictures, read one by one.
  let read = 0;
  for (const [done, index] of scans.entries()) {
    throwIfAborted(ctx.signal);
    const points = doc.pageSize(index);
    const size = points ? ocrRenderSize(points.width, points.height) : null;
    const raster = size ? doc.renderPage(index, size) : null;
    if (!size || !raster) {
      return { status: 'failed', code: 'read-error', detail: `Page ${index + 1} is damaged.` };
    }
    const text = await reader.read(toGrey(raster), size.dpi, (fraction) =>
      ctx.progress(task.jobId, pageProgress(READ_START, READ_END, scans.length, done, fraction)),
    );
    if (typeof text !== 'string') return text;
    // A page may have a few words of its own (its number, say) over a scan:
    // whichever says more is kept.
    if (foundText(text) && inkOf(text) > inkOf(pages[index]!)) {
      pages[index] = text;
      read += 1;
    }
    ctx.progress(task.jobId, pageProgress(READ_START, READ_END, scans.length, done, 1));
  }
  return { pages, read };
}

async function imageText(
  task: SingleTask,
  ctx: JobContext,
  reader: Reader,
): Promise<Found | Outcome> {
  const source = await openSource(task.inputPath);
  const metas = await imagePages(source);
  if (!Array.isArray(metas)) return metas;
  const total = metas.length;

  const pages: string[] = [];
  let read = 0;
  for (let page = 0; page < total; page += 1) {
    throwIfAborted(ctx.signal);
    let prepared;
    try {
      prepared = await preparePage(task.inputPath, source, metas[page]!, total > 1 ? page : null);
    } catch (error) {
      if (ctx.signal.aborted || !isDecodeError(error)) throw error;
      return total > 1
        ? {
            ...UNREADABLE,
            detail: `Page ${page + 1} is damaged, or is not an image this tool can read.`,
          }
        : UNREADABLE;
    }
    const text = await reader.read(prepared.grey, prepared.dpi, (fraction) =>
      ctx.progress(task.jobId, pageProgress(READ_START, READ_END, total, page, fraction)),
    );
    if (typeof text !== 'string') return text;
    pages.push(text);
    if (foundText(text)) read += 1;
    ctx.progress(task.jobId, pageProgress(READ_START, READ_END, total, page, 1));
  }
  return { pages, read };
}

/** "Text of 10 of 12 pages; 3 were scans, read as well as they could be; 2 had no text." */
export function summary(total: number, withText: number, read: number): string {
  const all = withText === total;
  const parts = [
    total === 1
      ? 'Text of the page'
      : all
        ? `Text of all ${count(total, 'page')}`
        : `Text of ${withText.toLocaleString('en-US')} of ${count(total, 'page')}`,
  ];
  if (read > 0) {
    parts.push(
      total === 1
        ? 'it was a scan, read as well as it could be'
        : `${read.toLocaleString('en-US')} ${read === 1 ? 'was a scan' : 'were scans'}, read as well as ${read === 1 ? 'it' : 'they'} could be`,
    );
  }
  if (!all) parts.push(`${(total - withText).toLocaleString('en-US')} had no text`);
  return `${parts.join('; ')}.`;
}

/**
 * Extract text: saves the text of a PDF, a scan or a photo as a plain text
 * file. Text a PDF already has is taken as it is; a page that is a picture is
 * read by Tesseract, in the languages chosen.
 */
export async function extractText(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = ExtractTextOptionsSchema.parse(task.options);
  const pdf = extname(task.inputPath).toLowerCase() === '.pdf';
  const reader = new Reader(options.languages, ctx);

  let found: Found | Outcome;
  try {
    if (pdf) {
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
            found = await pdfText(opened.doc, task, ctx, reader);
          } finally {
            opened.doc.close();
          }
      }
    } else {
      found = await imageText(task, ctx, reader);
    }
  } catch (error) {
    if (!ctx.signal.aborted && (error instanceof OcrCrash || error instanceof PdfiumCrash)) {
      return error.outOfMemory ? OUT_OF_MEMORY : READER_STOPPED;
    }
    throw error;
  } finally {
    await reader.stop();
  }
  if (isOutcome(found)) return found;
  throwIfAborted(ctx.signal);

  const texts = found.pages.map(tidyPageText);
  const withText = texts.filter((text) => text !== '');
  if (withText.length === 0) {
    return {
      status: 'skipped',
      code: 'no-text',
      detail: texts.length === 1 ? 'No text was found.' : 'No text was found on any page.',
    };
  }
  // One page after another, an empty line between them, with the line ends
  // this computer's programs expect.
  const body = `${withText.join(PAGE_BREAK)}\n`.replace(/\n/g, EOL);
  const bytes = Buffer.from(body, 'utf8');
  await writeFileAtomic(task.outputPath, bytes);
  ctx.progress(task.jobId, 1);

  return {
    status: 'done',
    outputBytes: bytes.length,
    detail:
      !pdf && texts.length === 1
        ? 'Read the text in the image.'
        : summary(texts.length, withText.length, found.read),
  };
}
