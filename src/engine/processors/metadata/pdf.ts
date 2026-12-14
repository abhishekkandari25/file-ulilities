import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { inspectPdf } from '../pdf-compress/inspect';
import { DAMAGED, ENGINE_MISSING, pageCount, qpdfSucceeded, runQpdf } from '../pdf-pages/qpdf';
import { qpdfJson } from '../watermark/page-sizes';
import { count, NOTHING_TO_REMOVE } from './common';

// A PDF says who made it, with what and when in two places: the document
// information (a short list: title, author, subject, keywords, the programs
// that made it, two dates) and the XMP metadata, a longer description of the
// same that newer programs write beside it. Both are taken out by qpdf, which
// copies everything else (pages, forms, links, bookmarks, the limits on
// printing and copying) as it is.

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const REF = /^(\d+) (\d+) R$/;
const refArg = (ref: string): string | null => {
  const match = REF.exec(ref);
  return match ? `--json-object=${match[1]},${match[2]}` : null;
};

interface Found {
  /** qpdf's own description of the file, handed back to it with the change. */
  header: unknown;
  trailer: Dict;
  /** How many entries the document information has. */
  properties: number;
  /** Whether the file carries XMP metadata. */
  xmp: boolean;
}

/** The second part of qpdf's JSON: the objects asked for, by name. */
function objectsOf(json: Dict | null): { header: unknown; objects: Dict } | null {
  const parts = Array.isArray(json?.qpdf) ? (json.qpdf as unknown[]) : null;
  return parts && isDict(parts[1]) ? { header: parts[0], objects: parts[1] } : null;
}

const valueOf = (entry: unknown): unknown =>
  isDict(entry) ? (isDict(entry.stream) ? entry.stream.dict : entry.value) : undefined;

/** What the file says about itself; null when qpdf cannot tell. */
async function look(qpdf: string, file: string, ctx: JobContext): Promise<Found | null> {
  const first = objectsOf(
    await qpdfJson(qpdf, ['--json-key=qpdf', '--json-object=trailer', file], ctx),
  );
  const trailer = first ? valueOf(first.objects.trailer) : undefined;
  if (!first || !isDict(trailer)) return null;

  const root = trailer['/Root'];
  const info = trailer['/Info'];
  const wanted = [root, info]
    .map((ref) => (typeof ref === 'string' ? refArg(ref) : null))
    .filter((arg): arg is string => arg !== null);
  const second =
    wanted.length > 0
      ? objectsOf(await qpdfJson(qpdf, ['--json-key=qpdf', ...wanted, file], ctx))
      : null;
  const resolve = (value: unknown): unknown =>
    typeof value === 'string' && REF.test(value) ? valueOf(second?.objects[`obj:${value}`]) : value;

  const catalog = resolve(root);
  if (!isDict(catalog)) return null;
  const list = resolve(info);
  const properties = isDict(list)
    ? Object.values(list).filter((value) => value !== null && value !== undefined).length
    : 0;
  const metadata = catalog['/Metadata'];
  return {
    header: first.header,
    trailer,
    properties,
    xmp: metadata !== null && metadata !== undefined,
  };
}

/** A copy of a PDF without its document information and XMP metadata. */
export async function cleanPdf(
  input: string,
  output: string,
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
  if (info.signed) {
    return {
      status: 'skipped',
      code: 'signed',
      detail: 'Is digitally signed: a copy without its metadata would break the signature.',
    };
  }
  onProgress(0.15);

  const found = await look(qpdf, input, ctx);
  const pages = await pageCount(qpdf, input, ctx);
  if (!found || pages === null) return DAMAGED;
  if (found.properties === 0 && !found.xmp) return NOTHING_TO_REMOVE;
  throwIfAborted(ctx.signal);
  onProgress(0.3);

  const partial = partialPathFor(output);
  const change = `${partial}.change.json`;
  await mkdir(dirname(output), { recursive: true });
  try {
    // The file's trailer as it is, but for the pointer to the document
    // information: with nothing pointing at it, qpdf leaves it out.
    const trailer = Object.fromEntries(
      Object.entries(found.trailer).filter(([key]) => key !== '/Info'),
    );
    await writeFile(
      change,
      JSON.stringify({ qpdf: [found.header, { trailer: { value: trailer } }] }),
    );
    const args = [input, `--update-from-json=${change}`, '--remove-metadata', partial];
    const written = qpdfSucceeded(await runQpdf(qpdf, args, ctx));
    throwIfAborted(ctx.signal);
    onProgress(0.8);

    // The copy is only kept when it has every page and nothing left to remove.
    const after = written ? await look(qpdf, partial, ctx) : null;
    const complete = written && (await pageCount(qpdf, partial, ctx)) === pages;
    if (!after || !complete) {
      await rm(partial, { force: true });
      return DAMAGED;
    }
    if (after.properties > 0 || after.xmp) {
      await rm(partial, { force: true });
      return {
        status: 'failed',
        code: 'error',
        detail: 'Its metadata could not be removed.',
      };
    }
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(change, { force: true }).catch(() => undefined);
  }
  onProgress(1);

  const removed: string[] = [];
  if (found.properties > 0) removed.push(count(found.properties, 'property', 'properties'));
  if (found.xmp) removed.push('the XMP metadata');
  return {
    status: 'done',
    outputBytes: (await stat(output)).size,
    detail: `Removed ${removed.join(' and ')}.`,
  };
}
