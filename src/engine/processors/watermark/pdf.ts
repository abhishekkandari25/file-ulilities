import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import type { WatermarkOptions } from '@shared/tools/watermark';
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
import { watermarkStampPdf } from './art';
import type { Size } from './layout';
import type { TextOutline } from './outline';
import { pageSizes } from './page-sizes';

/** Pages smaller than this (in points) show nothing a watermark could go on. */
const MIN_SIDE = 1;

interface SizeGroup {
  size: Size;
  /** Page numbers, from 1. */
  pages: number[];
}

/** Pages of the same size share one watermark page. */
function groupBySize(sizes: readonly Size[]): SizeGroup[] {
  const groups = new Map<string, SizeGroup>();
  sizes.forEach((size, index) => {
    if (size.width < MIN_SIDE || size.height < MIN_SIDE) return;
    const rounded = {
      width: Math.round(size.width * 100) / 100,
      height: Math.round(size.height * 100) / 100,
    };
    const key = `${rounded.width}x${rounded.height}`;
    const group = groups.get(key) ?? { size: rounded, pages: [] };
    group.pages.push(index + 1);
    groups.set(key, group);
  });
  return [...groups.values()];
}

/**
 * A copy of a PDF with the watermark laid over every page. qpdf does the
 * laying over, so everything else in the file (text, forms, links, its
 * limits on printing and copying) is kept as it was.
 */
export async function watermarkPdf(
  input: string,
  output: string,
  outline: TextOutline,
  options: WatermarkOptions,
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<Outcome> {
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;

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
  const groups = groupBySize(sizes);
  onProgress(0.3);

  const partial = partialPathFor(output);
  const stamp = `${partial}.watermark.pdf`;
  await mkdir(dirname(output), { recursive: true });
  try {
    await writeFile(
      stamp,
      await watermarkStampPdf(
        groups.map((group) => group.size),
        outline,
        options,
      ),
    );
    throwIfAborted(ctx.signal);
    onProgress(0.4);

    // One overlay per page size, each repeating its own watermark page on
    // the pages of that size.
    const args = [input];
    groups.forEach((group, index) => {
      args.push(
        '--overlay',
        stamp,
        `--to=${qpdfRange(group.pages)}`,
        '--from=',
        `--repeat=${index + 1}`,
        '--',
      );
    });
    args.push(partial);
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

  const pages = sizes.length;
  const notes = [`Watermarked ${pages} ${pages === 1 ? 'page' : 'pages'}.`];
  if (info.signed) notes.push('The signature is not valid in this copy.');
  return {
    status: 'done',
    outputBytes: (await stat(output)).size,
    detail: notes.join(' '),
    ...(info.signed ? { warning: true } : {}),
  };
}
