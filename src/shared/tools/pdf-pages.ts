import { z } from 'zod';
import type { ToolManifest } from './types';

/**
 * - `keep`: a copy with only the pages listed, in the order listed
 * - `remove`: a copy without the pages listed
 * - `rotate`: a copy with the pages listed turned
 * - `split`: a folder of smaller PDFs
 */
export const PDF_PAGE_ACTIONS = ['keep', 'remove', 'rotate', 'split'] as const;
export type PdfPageAction = (typeof PDF_PAGE_ACTIONS)[number];

export const PDF_ROTATIONS = ['right', 'left', 'upside-down'] as const;
export type PdfRotation = (typeof PDF_ROTATIONS)[number];

/** Clockwise degrees for each way of turning a page. */
export const ROTATION_DEGREES: Record<PdfRotation, number> = {
  right: 90,
  'upside-down': 180,
  left: 270,
};

export const PdfPagesOptionsSchema = z.strictObject({
  action: z.enum(PDF_PAGE_ACTIONS),
  /** Which pages, as typed: "1-3, 5, 8-last, odd". Unused when splitting every N pages. */
  pages: z.string().max(500),
  rotation: z.enum(PDF_ROTATIONS),
  /** `every`: a new file every `every` pages. `ranges`: one file per item of `pages`. */
  splitBy: z.enum(['every', 'ranges']),
  every: z.number().int().min(1).max(10_000),
});

export type PdfPagesOptions = z.infer<typeof PdfPagesOptionsSchema>;

/** Whether these options read the page list at all. */
export const needsPageSelection = (options: PdfPagesOptions): boolean =>
  options.action !== 'split' || options.splitBy === 'ranges';

// ── Page selection ─────────────────────────────────────────────────────────
// One list applies to every file in the batch, and files differ in length,
// so "last" means the last page of whichever file it is applied to.

/** A page number, or the last page of the file. */
export type PageRef = number | 'last';

export type PageItem = { kind: 'range'; from: PageRef; to: PageRef } | { kind: 'odd' | 'even' };

export type PageSelection = { ok: true; items: PageItem[] } | { ok: false; error: string };

export const PAGE_SELECTION_EXAMPLE = '1-3, 5, 8-last';

const SINGLE = /^(\d+|last)$/;
// A dash of any width, since a list pasted from a document may carry an en dash.
const RANGE = /^(\d+|last)?\s*[-‐‑–—]\s*(\d+|last)?$/;

/** A page reference, `open` when it was left out ("8-" or "-3"); null when it is no page. */
function refOf(text: string | undefined, open: PageRef): PageRef | null {
  if (text === undefined) return open;
  if (text === 'last') return 'last';
  const page = Number(text);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

function itemOf(piece: string): PageItem | null {
  if (piece === 'all') return { kind: 'range', from: 1, to: 'last' };
  if (piece === 'odd' || piece === 'even') return { kind: piece };
  const single = SINGLE.exec(piece);
  if (single) {
    const page = refOf(single[1], 1);
    return page === null ? null : { kind: 'range', from: page, to: page };
  }
  const range = RANGE.exec(piece);
  if (!range || (range[1] === undefined && range[2] === undefined)) return null;
  const from = refOf(range[1], 1);
  const to = refOf(range[2], 'last');
  return from === null || to === null ? null : { kind: 'range', from, to };
}

/**
 * Reads a list such as "1-3, 5, 8-last, odd". Items are pages ("5"), ranges
 * ("1-3", "8-" to the end, "-3" from the start, "5-1" backwards), "last",
 * "odd", "even" and "all".
 */
export function parsePageSelection(text: string): PageSelection {
  const pieces = text
    .toLowerCase()
    .split(',')
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
  if (pieces.length === 0) {
    return { ok: false, error: `Type the pages, for example ${PAGE_SELECTION_EXAMPLE}.` };
  }
  const items: PageItem[] = [];
  for (const piece of pieces) {
    const item = itemOf(piece);
    if (!item) {
      return {
        ok: false,
        error: `“${piece}” is not a page or a range. Type pages like ${PAGE_SELECTION_EXAMPLE}.`,
      };
    }
    items.push(item);
  }
  return { ok: true, items };
}

/**
 * The pages one item stands for in a file of `total` pages, in its own
 * order. `missing` is told the lowest page it names that the file lacks.
 */
function expand(item: PageItem, total: number, missing: (page: number) => void): number[] {
  const pages: number[] = [];
  if (item.kind !== 'range') {
    for (let page = item.kind === 'odd' ? 1 : 2; page <= total; page += 2) pages.push(page);
    return pages;
  }
  const from = item.from === 'last' ? total : item.from;
  const to = item.to === 'last' ? total : item.to;
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  if (high > total) missing(Math.max(low, total + 1));
  const top = Math.min(high, total);
  if (from <= to) for (let page = low; page <= top; page += 1) pages.push(page);
  else for (let page = top; page >= low; page -= 1) pages.push(page);
  return pages;
}

export interface ResolvedPages {
  /** Page numbers in the order asked for, each once. */
  pages: number[];
  /** The lowest page asked for that the file does not have, or null. */
  missing: number | null;
}

/** Every page the list names in a file of `total` pages. */
export function resolvePages(items: readonly PageItem[], total: number): ResolvedPages {
  let missing: number | null = null;
  const note = (page: number): void => {
    missing = missing === null ? page : Math.min(missing, page);
  };
  const pages = new Set<number>();
  for (const item of items) for (const page of expand(item, total, note)) pages.add(page);
  return { pages: [...pages], missing };
}

export interface PagePart {
  /** How the part's file is named: "01-03", "05", "odd". */
  label: string;
  pages: number[];
}

/** One part per item of the list, for splitting by ranges. Empty and repeated parts are dropped. */
export function resolveParts(
  items: readonly PageItem[],
  total: number,
): { parts: PagePart[]; missing: number | null } {
  let missing: number | null = null;
  const note = (page: number): void => {
    missing = missing === null ? page : Math.min(missing, page);
  };
  const width = String(total).length;
  const pad = (page: number): string => String(page).padStart(width, '0');
  const parts: PagePart[] = [];
  const labels = new Set<string>();
  for (const item of items) {
    const pages = expand(item, total, note);
    const first = pages[0];
    const last = pages[pages.length - 1];
    if (first === undefined || last === undefined) continue;
    const label =
      item.kind !== 'range'
        ? item.kind
        : first === last
          ? pad(first)
          : `${pad(first)}-${pad(last)}`;
    if (labels.has(label)) continue;
    labels.add(label);
    parts.push({ label, pages });
  }
  return { parts, missing };
}

// ── Manifest ───────────────────────────────────────────────────────────────

export const pdfPagesManifest: ToolManifest<PdfPagesOptions> = {
  id: 'pdf-pages',
  title: 'PDF Pages',
  mode: 'per-file',
  accepts: ['.pdf'],
  optionsSchema: PdfPagesOptionsSchema,
  defaults: { action: 'keep', pages: '', rotation: 'right', splitBy: 'every', every: 1 },
  presets: [],
  outputExt: (_inputExt, options) => (options.action === 'split' ? '' : '.pdf'),
  outputKind: (options) => (options.action === 'split' ? 'folder' : 'file'),
  validate: (options) => {
    if (!needsPageSelection(options)) return null;
    const selection = parsePageSelection(options.pages);
    return selection.ok ? null : selection.error;
  },
};
