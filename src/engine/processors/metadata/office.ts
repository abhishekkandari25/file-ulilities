import { readFile } from 'node:fs/promises';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, type Entry } from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import type { Outcome } from '@shared/engine-protocol';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { decode, repackage } from '../unlock/office-edit';
import { count, NOTHING_TO_REMOVE } from './common';

// A Word, Excel or PowerPoint file (Office 2007 and later) is a ZIP package.
// What it says about itself is in up to three small XML parts: the core
// properties (title, subject, author, keywords, comments, last modified by,
// revision, dates), the extended ones (company, manager, template, editing
// time, the program and its version, counts of pages and words) and any
// custom ones. Each part is kept, emptied: the package then needs no other
// change, and every other part is copied as it is, byte for byte.

type Failure = Extract<Outcome, { status: 'failed' }>;

const DAMAGED: Failure = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really an Office document.',
};

const isZip = (bytes: Uint8Array): boolean => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** The container of the Office 97–2003 formats, and of any encrypted Office file. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const isCompoundFile = (bytes: Uint8Array): boolean =>
  COMPOUND_FILE.every((byte, index) => bytes[index] === byte);

/** Where the property parts are by convention; `_rels/.rels` may name others. */
const USUAL_PARTS = ['docProps/core.xml', 'docProps/app.xml', 'docProps/custom.xml'];
const PROPERTY_RELATIONSHIP = /\/(?:core-properties|extended-properties|custom-properties)$/;

/** A part larger than this is not a list of properties. */
const MAX_PROPERTIES_BYTES = 16 * 1024 * 1024;
/** The text of a Word document is looked through for tracked changes up to this size. */
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024;

/** Parts that hold comments, or the people who made comments and changes. */
const NAMES_PEOPLE = [
  /^word\/(?:comments\w*|people)\.xml$/i,
  /^xl\/(?:comments\d*\.xml$|threadedComments\/|persons\/)/i,
  /^ppt\/(?:commentAuthors\.xml$|authors\.xml$|comments\/)/i,
];
/** A tracked change in a Word document, which carries its author's name. */
const TRACKED_CHANGE = /<w:(?:ins|del|moveFrom|moveTo)\b[^>]*\bw:author\s*=/;

/** The property parts the package's own list of relationships points at. */
export function propertyTargets(rels: string): string[] {
  const targets: string[] = [];
  for (const match of rels.matchAll(
    /<(?:[\w.-]+:)?Relationship\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g,
  )) {
    const attribute = (name: string): string | undefined =>
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
        .exec(match[1]!)
        ?.slice(1)
        .find(Boolean);
    const type = attribute('Type');
    const target = attribute('Target');
    if (!type || !target || !PROPERTY_RELATIONSHIP.test(type)) continue;
    if (attribute('TargetMode')?.toLowerCase() === 'external') continue;
    targets.push(target.replace(/^\/+/, ''));
  }
  return targets;
}

// Anything that is not an element, then an element's tag: `</name>`,
// `<name attributes>` or `<name attributes/>`. Quoted values may hold ">".
const MARKUP =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:[^>"']|"[^"]*"|'[^']*')*>|<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/**
 * A properties part with everything inside its outermost element taken out,
 * and how many properties that was. The element itself is kept exactly as it
 * is written, so the part stays what the package says it is. Null when the
 * text is not an XML part this can read.
 */
export function emptyProperties(xml: string): { xml: string; removed: number } | null {
  let depth = 0;
  let removed = 0;
  let root: { name: string; end: number } | null = null;
  for (const match of xml.matchAll(MARKUP)) {
    const name = match[2];
    if (name === undefined) continue;
    const closing = match[1] === '/';
    const selfClosing = match[4] === '/';
    if (closing) {
      depth -= 1;
      if (depth === 0 && root) {
        if (name !== root.name) return null;
        return { xml: `${xml.slice(0, root.end)}</${root.name}>`, removed };
      }
      if (depth < 0) return null;
      continue;
    }
    if (depth === 0) {
      if (root) return null;
      // An outermost element with nothing in it has nothing to remove.
      if (selfClosing) return { xml, removed: 0 };
      root = { name, end: match.index + match[0].length };
    } else if (depth === 1) {
      removed += 1;
    }
    if (!selfClosing) depth += 1;
  }
  return null;
}

/** A copy of a Word, Excel or PowerPoint file with its properties emptied. */
export async function cleanOffice(
  input: string,
  output: string,
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<Outcome> {
  const file = await readFile(input);
  throwIfAborted(ctx.signal);

  if (!isZip(file)) {
    if (!isCompoundFile(file)) return DAMAGED;
    let encrypted: boolean;
    try {
      encrypted = officeCrypto.isEncrypted(file);
    } catch {
      return DAMAGED;
    }
    return encrypted
      ? {
          status: 'skipped',
          code: 'password-protected',
          detail: 'Has a password. Unlock it first.',
        }
      : {
          status: 'failed',
          code: 'unsupported',
          detail:
            'It is in an older Office format, whatever its name says. Save it as .docx, .xlsx or .pptx first.',
        };
  }
  onProgress(0.2);

  const reader = new ZipReader(new Uint8ArrayReader(file));
  try {
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      return DAMAGED;
    }
    const byName = new Map(entries.map((entry) => [entry.filename.toLowerCase(), entry]));
    if (!byName.has('[content_types].xml')) return DAMAGED;

    const text = async (entry: Entry, limit: number): Promise<ReturnType<typeof decode> | null> => {
      if (entry.directory || entry.encrypted || entry.uncompressedSize > limit) return null;
      throwIfAborted(ctx.signal);
      try {
        return decode(await entry.getData(new Uint8ArrayWriter(), { signal: ctx.signal }));
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return null;
      }
    };

    const names = new Set(USUAL_PARTS);
    const rels = byName.get('_rels/.rels');
    const relsText = rels ? await text(rels, MAX_PROPERTIES_BYTES) : null;
    for (const target of propertyTargets(relsText?.text ?? '')) names.add(target);

    const edited = new Map<Entry, Uint8Array>();
    let removed = 0;
    for (const name of names) {
      const entry = byName.get(name.toLowerCase());
      const part = entry ? await text(entry, MAX_PROPERTIES_BYTES) : null;
      const emptied = part ? emptyProperties(part.text) : null;
      if (!entry || !part || !emptied || emptied.removed === 0) continue;
      edited.set(entry, part.encode(emptied.xml));
      removed += emptied.removed;
    }
    if (removed === 0) return NOTHING_TO_REMOVE;
    onProgress(0.5);

    // What this tool leaves in the file, so that the row can say so.
    let namesPeople = entries.some((entry) =>
      NAMES_PEOPLE.some((pattern) => pattern.test(entry.filename)),
    );
    const document = byName.get('word/document.xml');
    if (!namesPeople && document) {
      const body = await text(document, MAX_DOCUMENT_BYTES);
      namesPeople = body !== null && TRACKED_CHANGE.test(body.text);
    }

    const bytes = await repackage(reader, entries, edited, ctx.signal);
    throwIfAborted(ctx.signal);
    await writeFileAtomic(output, bytes);
    onProgress(1);

    const done = `Removed ${count(removed, 'property', 'properties')}.`;
    return namesPeople
      ? {
          status: 'done',
          outputBytes: bytes.length,
          warning: true,
          detail: `${done} Comments or tracked changes in it still name people.`,
        }
      : { status: 'done', outputBytes: bytes.length, detail: done };
  } finally {
    await reader.close().catch(() => undefined);
  }
}
