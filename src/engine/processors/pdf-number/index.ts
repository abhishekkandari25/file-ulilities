import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import {
  fillTokens,
  formatDate,
  lastNumber,
  numberTextProblem,
  PdfNumberOptionsSchema,
  tokensOf,
  type TokenValues,
} from '@shared/tools/pdf-number';
import { normalizeWatermarkText, undrawableCharacters } from '@shared/tools/watermark';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { inspectPdf } from '../pdf-compress/inspect';
import {
  DAMAGED,
  ENGINE_MISSING,
  pageCount,
  qpdfRange,
  qpdfSucceeded,
  runQpdf,
} from '../pdf-pages/qpdf';
import { pageSizes } from '../watermark/page-sizes';
import { numberStampPdf, type PageLines } from './stamp';

/** Pages smaller than this (in points) show nothing a line could go on. */
const MIN_SIDE = 1;

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Page numbers: a copy of a PDF with a line along the top of every page, one
 * along the bottom, or both, each of which can count the pages. qpdf lays the
 * lines over the pages, so everything else in the file (text, forms, links,
 * its limits on printing and copying) is kept as it was.
 */
export async function numberPages(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = PdfNumberOptionsSchema.parse(task.options);
  const problem = numberTextProblem(options);
  if (problem) return { status: 'failed', code: 'error', detail: problem };

  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;
  const input = task.inputPath;
  const output = task.outputPath;
  const onProgress = (fraction: number): void => ctx.progress(task.jobId, fraction);

  const info = await inspectPdf(qpdf, input, ctx);
  if (info.kind === 'unreadable') return DAMAGED;
  if (info.kind === 'locked') {
    return {
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    };
  }
  onProgress(0.1);

  const sizes = await pageSizes(qpdf, input, ctx);
  if (!sizes) return DAMAGED;
  throwIfAborted(ctx.signal);
  onProgress(0.3);

  const used = tokensOf(`${options.header} ${options.footer}`);
  const file = normalizeWatermarkText(basename(input, extname(input)));
  if (used.includes('file')) {
    const missing = undrawableCharacters(file);
    if (missing.length > 0) {
      const shown = missing.slice(0, 5).join(' ');
      const more = missing.length > 5 ? ' and others' : '';
      return {
        status: 'failed',
        code: 'error',
        detail: `Its name has ${shown}${more}, which cannot be drawn. Rename the file, or leave {file} out.`,
      };
    }
  }

  // One date for the whole file, even when midnight passes meanwhile.
  const date = formatDate(new Date(), options.dateStyle);
  const values = (index: number): TokenValues => ({
    page: options.start + index,
    total: lastNumber(options.start, sizes.length),
    date,
    file,
  });
  /** Page numbers, from 1, of the pages that get a line. */
  const numbered: number[] = [];
  const lines: PageLines[] = [];
  sizes.forEach((size, index) => {
    if (options.skipFirst && index === 0) return;
    if (size.width < MIN_SIDE || size.height < MIN_SIDE) return;
    numbered.push(index + 1);
    lines.push({
      size,
      header: fillTokens(options.header, values(index), options.digits),
      footer: fillTokens(options.footer, values(index), options.digits),
    });
  });
  if (numbered.length === 0) {
    return {
      status: 'skipped',
      code: 'page-selection',
      detail: options.skipFirst
        ? 'It has one page, and the first page is left as it is.'
        : 'Its pages are too small to draw on.',
    };
  }

  const partial = partialPathFor(output);
  const stamp = `${partial}.numbers.pdf`;
  await mkdir(dirname(output), { recursive: true });
  try {
    await writeFile(stamp, await numberStampPdf(lines, options));
    throwIfAborted(ctx.signal);
    onProgress(0.5);

    // The stamp's pages go, in order, onto the pages that get a line.
    const args = [input, '--overlay', stamp, `--to=${qpdfRange(numbered)}`, '--', partial];
    const written = qpdfSucceeded(await runQpdf(qpdf, args, ctx));
    // A copy must have every page of the original.
    if (!written || (await pageCount(qpdf, partial, ctx)) !== sizes.length) {
      await rm(partial, { force: true });
      return DAMAGED;
    }
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(stamp, { force: true }).catch(() => undefined);
  }
  onProgress(1);

  const notes: string[] = [];
  if (used.includes('page')) {
    const number = (page: number): string => fillTokens('{page}', values(page - 1), options.digits);
    const first = number(numbered[0]!);
    const last = number(numbered[numbered.length - 1]!);
    notes.push(
      numbered.length === 1
        ? `Numbered 1 page, ${first}.`
        : `Numbered ${count(numbered.length, 'page')}, ${first} to ${last}.`,
    );
  } else {
    notes.push(`Added to ${count(numbered.length, 'page')}.`);
  }
  if (info.signed) notes.push('The signature is not valid in this copy.');
  return {
    status: 'done',
    outputBytes: (await stat(output)).size,
    detail: notes.join(' '),
    ...(info.signed ? { warning: true } : {}),
  };
}
