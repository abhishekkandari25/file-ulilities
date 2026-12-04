import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import {
  needsPageSelection,
  parsePageSelection,
  PdfPagesOptionsSchema,
  resolvePages,
  resolveParts,
  ROTATION_DEGREES,
  type PagePart,
  type PageItem,
  type PdfPagesOptions,
  type PdfRotation,
} from '@shared/tools/pdf-pages';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { inspectPdf } from '../pdf-compress/inspect';
import { DAMAGED, ENGINE_MISSING, pageCount, qpdfRange, qpdfSucceeded, runQpdf } from './qpdf';

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

const TURNS: Record<PdfRotation, string> = {
  right: 'to the right',
  left: 'to the left',
  'upside-down': 'upside down',
};

type Plan =
  | { kind: 'skip'; detail: string }
  /** A copy made of these pages, in this order. */
  | { kind: 'select'; pages: number[]; summary: string }
  | { kind: 'rotate'; pages: number[]; summary: string }
  | { kind: 'split-every'; every: number; summary: string }
  | { kind: 'split-parts'; parts: PagePart[]; summary: string };

/** What to do with a file of `total` pages; `missing` is a page asked for that it lacks. */
function planFor(
  options: PdfPagesOptions,
  items: readonly PageItem[],
  total: number,
): { plan: Plan; missing: number | null } {
  const none = { plan: { kind: 'skip', detail: `It has only ${count(total, 'page')}.` } as Plan };
  const of = `of ${count(total, 'page')}`;

  switch (options.action) {
    case 'keep': {
      const { pages, missing } = resolvePages(items, total);
      if (pages.length === 0) return { ...none, missing: null };
      return { plan: { kind: 'select', pages, summary: `Kept ${pages.length} ${of}.` }, missing };
    }
    case 'remove': {
      const { pages, missing } = resolvePages(items, total);
      if (pages.length === 0) return { ...none, missing: null };
      const gone = new Set(pages);
      const kept: number[] = [];
      for (let page = 1; page <= total; page += 1) if (!gone.has(page)) kept.push(page);
      if (kept.length === 0) {
        return { plan: { kind: 'skip', detail: 'That would remove every page.' }, missing: null };
      }
      return {
        plan: { kind: 'select', pages: kept, summary: `Removed ${pages.length} ${of}.` },
        missing,
      };
    }
    case 'rotate': {
      const { pages, missing } = resolvePages(items, total);
      if (pages.length === 0) return { ...none, missing: null };
      return {
        plan: {
          kind: 'rotate',
          pages: [...pages].sort((a, b) => a - b),
          summary: `Turned ${pages.length} ${of} ${TURNS[options.rotation]}.`,
        },
        missing,
      };
    }
    case 'split': {
      if (options.splitBy === 'every') {
        if (total <= options.every) {
          const detail = `It has only ${count(total, 'page')}, so there is nothing to split.`;
          return { plan: { kind: 'skip', detail }, missing: null };
        }
        const files = Math.ceil(total / options.every);
        return {
          plan: {
            kind: 'split-every',
            every: options.every,
            summary: `Split into ${files} files.`,
          },
          missing: null,
        };
      }
      const { parts, missing } = resolveParts(items, total);
      if (parts.length === 0) return { ...none, missing: null };
      return {
        plan: {
          kind: 'split-parts',
          parts,
          summary: `Split into ${count(parts.length, 'file')}.`,
        },
        missing,
      };
    }
  }
}

/** One PDF made from the input, written to `partial`. */
function writeCopy(
  qpdf: string,
  input: string,
  partial: string,
  plan: Extract<Plan, { kind: 'select' | 'rotate' }>,
  rotation: PdfRotation,
  ctx: JobContext,
) {
  const args =
    plan.kind === 'rotate'
      ? [input, partial, `--rotate=+${ROTATION_DEGREES[rotation]}:${qpdfRange(plan.pages)}`]
      : [input, '--pages', '.', qpdfRange(plan.pages), '--', partial];
  return runQpdf(qpdf, args, ctx);
}

/**
 * The parts of a split, written into the folder `partial` as
 * "<name>-01.pdf", "<name>-04-06.pdf", "<name>-odd.pdf". False when qpdf could
 * not write them.
 */
async function writeParts(
  qpdf: string,
  task: SingleTask,
  partial: string,
  plan: Extract<Plan, { kind: 'split-every' | 'split-parts' }>,
  ctx: JobContext,
): Promise<boolean> {
  const stem = basename(task.inputPath, extname(task.inputPath));
  await mkdir(partial);

  if (plan.kind === 'split-parts') {
    for (const [index, part] of plan.parts.entries()) {
      const out = join(partial, `${stem}-${part.label}.pdf`);
      const args = [task.inputPath, '--pages', '.', qpdfRange(part.pages), '--', out];
      if (!qpdfSucceeded(await runQpdf(qpdf, args, ctx))) return false;
      ctx.progress(task.jobId, 0.2 + (0.8 * (index + 1)) / plan.parts.length);
    }
    return true;
  }

  // qpdf names the parts itself, putting the page range where "%d" is. It
  // runs inside the folder and is given a name of the app's own, so a "%d" in
  // the user's file or folder names can never be mistaken for that.
  const args = [task.inputPath, `--split-pages=${plan.every}`, 'part-%d.pdf'];
  if (!qpdfSucceeded(await runQpdf(qpdf, args, ctx, { cwd: partial }))) return false;
  for (const name of await readdir(partial)) {
    const match = /^part-(\d+)(?:-(\d+))?\.pdf$/.exec(name);
    if (!match) continue;
    const [, first, last] = match;
    // A last part of one page comes out as "10-10".
    const label = last === undefined || last === first ? first : `${first}-${last}`;
    await rename(join(partial, name), join(partial, `${stem}-${label}.pdf`));
  }
  return true;
}

async function folderBytes(folder: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(folder)) total += (await stat(join(folder, name))).size;
  return total;
}

/**
 * A copy of a PDF with some of its pages kept, removed or turned, or a folder
 * of smaller PDFs split from it. The original is never touched.
 */
export async function processPdfPages(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = PdfPagesOptionsSchema.parse(task.options);
  let items: PageItem[] = [];
  if (needsPageSelection(options)) {
    const selection = parsePageSelection(options.pages);
    if (!selection.ok) return { status: 'failed', code: 'error', detail: selection.error };
    items = selection.items;
  }
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;

  const info = await inspectPdf(qpdf, task.inputPath, ctx);
  if (info.kind === 'unreadable') return DAMAGED;
  if (info.kind === 'locked') {
    return {
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    };
  }
  // A copy keeps the file's limits on printing and copying; qpdf writes split
  // parts without them, which is Unlock's job, not this tool's.
  if (info.restricted && options.action === 'split') {
    return {
      status: 'skipped',
      code: 'restricted',
      detail: 'Printing or copying is limited, and the parts would not keep that. Unlock it first.',
    };
  }
  ctx.progress(task.jobId, 0.1);

  const total = await pageCount(qpdf, task.inputPath, ctx);
  if (total === null) return DAMAGED;
  throwIfAborted(ctx.signal);
  const { plan, missing } = planFor(options, items, total);
  if (plan.kind === 'skip')
    return { status: 'skipped', code: 'page-selection', detail: plan.detail };
  ctx.progress(task.jobId, 0.2);

  const partial = partialPathFor(task.outputPath);
  const folder = plan.kind === 'split-every' || plan.kind === 'split-parts';
  await mkdir(dirname(task.outputPath), { recursive: true });
  try {
    const written = folder
      ? await writeParts(qpdf, task, partial, plan, ctx)
      : qpdfSucceeded(await writeCopy(qpdf, task.inputPath, partial, plan, options.rotation, ctx));
    if (!written) {
      await rm(partial, { recursive: true, force: true });
      return DAMAGED;
    }
    await rename(partial, task.outputPath);
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  const notes = [plan.summary];
  if (missing !== null) notes.push(`There is no page ${missing}.`);
  if (info.signed) {
    notes.push(
      folder
        ? 'The signature is not valid in the parts.'
        : 'The signature is not valid in this copy.',
    );
  }
  return {
    status: 'done',
    outputBytes: folder ? await folderBytes(task.outputPath) : (await stat(task.outputPath)).size,
    detail: notes.join(' '),
    ...(notes.length > 1 ? { warning: true } : {}),
  };
}
