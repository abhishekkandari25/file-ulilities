import type { JobContext } from '../../context';
import { qpdfSucceeded, runQpdf } from '../pdf-pages/qpdf';
import type { Size } from './layout';

// What qpdf's overlay fits a page's watermark into is the page's trim box
// (its own /TrimBox, else the /CropBox, else the /MediaBox, the last two
// inherited from the page tree), turned by its /Rotate so that the watermark
// stands upright for the reader. The sizes are read here from qpdf's JSON,
// asking only for the objects needed, so that a large file is never loaded
// whole into memory.

/** What a reader assumes for a page that gives no size at all. */
const LETTER: Size = { width: 612, height: 792 };

const MAX_OUTPUT = 64 * 1024 * 1024;
/** The page tree is rarely more than a few levels deep. */
const MAX_ROUNDS = 16;

const REF = /^(\d+) (\d+) R$/;
const isRef = (value: unknown): value is string => typeof value === 'string' && REF.test(value);

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Stands for an object not fetched yet. */
const MISSING = Symbol('missing');

export async function qpdfJson(
  qpdf: string,
  args: readonly string[],
  ctx: JobContext,
): Promise<Dict | null> {
  const result = await runQpdf(qpdf, ['--json=2', ...args], ctx, { maxOutputBytes: MAX_OUTPUT });
  if (!qpdfSucceeded(result)) return null;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    return isDict(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The size of each page as a reader sees it, in points, in page order; null
 * when qpdf cannot read the file's pages.
 */
export async function pageSizes(
  qpdf: string,
  file: string,
  ctx: JobContext,
): Promise<Size[] | null> {
  const listing = await qpdfJson(qpdf, ['--json-key=pages', file], ctx);
  const pages = Array.isArray(listing?.pages) ? (listing.pages as unknown[]) : null;
  if (!pages || pages.length === 0) return null;
  const pageRefs = pages.map((page) => (isDict(page) ? page.object : undefined));
  if (!pageRefs.every(isRef)) return null;

  const store = new Map<string, unknown>();

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const missing = new Set<string>();
    const sizes = pageRefs.map((ref) => sizeOf(ref, missing));
    if (missing.size === 0) return sizes as Size[];

    const wanted = [...missing].map((ref) => {
      const [, num, gen] = REF.exec(ref)!;
      return `--json-object=${num},${gen}`;
    });
    const fetched = await qpdfJson(qpdf, ['--json-key=qpdf', ...wanted, file], ctx);
    const objects = Array.isArray(fetched?.qpdf) ? fetched.qpdf[1] : undefined;
    if (!isDict(objects)) return null;
    for (const ref of missing) {
      const entry = objects[`obj:${ref}`];
      // An object the file does not have reads as null, as in any PDF reader.
      const value = isDict(entry) ? (isDict(entry.stream) ? entry.stream.dict : entry.value) : null;
      store.set(ref, value ?? null);
    }
  }
  return null;

  function deref(value: unknown, missing: Set<string>): unknown {
    if (!isRef(value)) return value;
    if (!store.has(value)) {
      missing.add(value);
      return MISSING;
    }
    return store.get(value);
  }

  function rect(value: unknown, missing: Set<string>): Size | undefined | typeof MISSING {
    const array = deref(value, missing);
    if (array === MISSING) return MISSING;
    if (!Array.isArray(array) || array.length !== 4) return undefined;
    const numbers = array.map((item) => deref(item, missing));
    if (numbers.includes(MISSING)) return MISSING;
    if (!numbers.every((item) => typeof item === 'number' && Number.isFinite(item))) {
      return undefined;
    }
    const [llx, lly, urx, ury] = numbers as number[];
    return { width: Math.abs(urx! - llx!), height: Math.abs(ury! - lly!) };
  }

  /** A key of the page, or of the nearest node above it that has it. */
  function inherited(page: Dict, key: string, missing: Set<string>): unknown {
    const seen = new Set<string>();
    let node: Dict = page;
    for (;;) {
      if (key in node) return node[key];
      const parent = node['/Parent'];
      if (!isRef(parent) || seen.has(parent)) return undefined;
      seen.add(parent);
      const next = deref(parent, missing);
      if (next === MISSING) return MISSING;
      if (!isDict(next)) return undefined;
      node = next;
    }
  }

  function sizeOf(ref: string, missing: Set<string>): Size | null {
    if (!store.has(ref)) {
      missing.add(ref);
      return null;
    }
    const page = store.get(ref);
    if (!isDict(page)) return LETTER;

    const boxes: Array<Size | undefined | typeof MISSING> = [];
    boxes.push(rect(page['/TrimBox'], missing));
    for (const key of ['/CropBox', '/MediaBox']) {
      const value = inherited(page, key, missing);
      boxes.push(value === MISSING ? MISSING : rect(value, missing));
    }
    const rotateValue = inherited(page, '/Rotate', missing);
    const rotate = rotateValue === MISSING ? MISSING : deref(rotateValue, missing);
    if (boxes.includes(MISSING) || rotate === MISSING) return null;

    const box = boxes.find((candidate): candidate is Size => candidate !== undefined) ?? LETTER;
    const turns = typeof rotate === 'number' ? Math.round(rotate / 90) : 0;
    return Math.abs(turns) % 2 === 1 ? { width: box.height, height: box.width } : box;
  }
}
