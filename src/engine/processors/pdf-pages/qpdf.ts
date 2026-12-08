import type { Outcome } from '@shared/engine-protocol';
import type { JobContext } from '../../context';
import type { ExecResult } from '../../lib/exec';

type Failure = Extract<Outcome, { status: 'failed' }>;

export const ENGINE_MISSING: Failure = {
  status: 'failed',
  code: 'engine-missing',
  detail: 'A part of the app needed for PDFs is missing. Reinstalling should fix it.',
};

export const DAMAGED: Failure = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a PDF.',
};

/** qpdf exits with 3 when it succeeded but had something to warn about. */
export const qpdfSucceeded = (result: ExecResult): boolean =>
  result.code === 0 || result.code === 3;

/**
 * Runs qpdf with its arguments on standard input (`@-`), one per line, so a
 * long list of files or pages never meets the command-line length limit and
 * every file name reaches qpdf exactly as it is.
 */
export function runQpdf(
  qpdf: string,
  args: readonly string[],
  ctx: JobContext,
  options: { cwd?: string; maxOutputBytes?: number } = {},
): Promise<ExecResult> {
  // A line break would split one argument into two.
  if (args.some((arg) => /[\r\n]/.test(arg))) {
    throw new Error('A file name contains a line break, which cannot be handed to qpdf.');
  }
  return ctx.exec(qpdf, ['@-'], { stdin: `${args.join('\n')}\n`, ...options });
}

export async function pageCount(
  qpdf: string,
  file: string,
  ctx: JobContext,
): Promise<number | null> {
  const result = await ctx.exec(qpdf, ['--show-npages', file]);
  const pages = Number.parseInt(result.stdout.trim(), 10);
  return qpdfSucceeded(result) && Number.isSafeInteger(pages) && pages > 0 ? pages : null;
}

/** Pages as qpdf takes them, runs shortened: [1,2,3,5,9,8] → "1-3,5,9,8". */
export function qpdfRange(pages: readonly number[]): string {
  const parts: string[] = [];
  let start = 0;
  while (start < pages.length) {
    let end = start;
    while (end + 1 < pages.length && pages[end + 1] === pages[end]! + 1) end += 1;
    parts.push(end - start >= 1 ? `${pages[start]}-${pages[end]}` : `${pages[start]}`);
    start = end + 1;
  }
  return parts.join(',');
}
