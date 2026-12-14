import {
  configure,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type Entry,
} from '@zip.js/zip.js';
import { throwIfAborted } from '../../lib/errors';

// Edit protection in Word, Excel and PowerPoint files (Office 2007 and later).
//
// A "password to modify", a protected sheet, a locked workbook structure and
// Word's "restrict editing" are not encryption. The file opens for anyone; a
// short element inside one of its XML parts tells the application to refuse
// changes until a password is typed. Taking that element out is all it takes
// to lift the protection, and no password is needed to do it. (Microsoft's
// own documentation says these are not security features.)
//
// Only that element is removed. Every other part of the file is copied as it
// is, still compressed, byte for byte.

// This already runs in a worker process of its own.
configure({ useWebWorkers: false });

type Attributes = ReadonlyMap<string, string>;
/** Whether an element, given its attributes, really protects anything. */
type Protects = (attributes: Attributes) => boolean;

const on = (value: string | undefined): boolean =>
  value !== undefined && /^(1|true|on)$/i.test(value.trim());

/** A stored password, in the old short form or as a salted hash. */
const hasPassword: Protects = (attributes) => {
  for (const [name, value] of attributes) {
    if (value !== '' && /password|hash/i.test(name)) return true;
  }
  return false;
};

interface Rule {
  /** The parts of the package the elements live in. */
  part: RegExp;
  /** Element (without its namespace prefix) → when it counts as protection. */
  elements: Record<string, Protects>;
}

// Elements that are present but switched off are left alone and not counted:
// a file is only called protected, and only rewritten, when something in it
// actually stops editing. "Read-only recommended" on its own is a suggestion,
// not a lock, and is left alone too.
const RULES: readonly Rule[] = [
  {
    // Word: "password to modify", and "restrict editing".
    part: /^word\/settings\.xml$/i,
    elements: {
      writeProtection: hasPassword,
      documentProtection: (attributes) => on(attributes.get('enforcement')),
    },
  },
  {
    // Excel: "password to modify", and a locked workbook structure.
    part: /^xl\/workbook\.xml$/i,
    elements: {
      fileSharing: hasPassword,
      workbookProtection: (attributes) =>
        hasPassword(attributes) ||
        on(attributes.get('lockStructure')) ||
        on(attributes.get('lockWindows')) ||
        on(attributes.get('lockRevision')),
    },
  },
  {
    // Excel: a protected sheet, of any kind.
    part: /^xl\/(?:worksheets|chartsheets|dialogsheets|macrosheets)\/[^/]+\.xml$/i,
    elements: {
      sheetProtection: (attributes) =>
        hasPassword(attributes) ||
        on(attributes.get('sheet')) ||
        on(attributes.get('content')) ||
        on(attributes.get('objects')),
    },
  },
  {
    // PowerPoint: "password to modify". Only ever present with a password.
    part: /^ppt\/presentation\.xml$/i,
    elements: { modifyVerifier: () => true },
  },
];

/** A part larger than this is copied as it is rather than held as one string. */
const MAX_PART_BYTES = 256 * 1024 * 1024;

function attributesOf(text: string): Attributes {
  const attributes = new Map<string, string>();
  const pattern = /(?:[^\s=:"'<>/]+:)?([^\s=:"'<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of text.matchAll(pattern)) {
    attributes.set(match[1]!, match[2] ?? match[3] ?? '');
  }
  return attributes;
}

/**
 * Removes the protecting elements from one XML part. Works on the text
 * directly rather than parsing and re-writing it, so that nothing else in the
 * part changes, not even its spacing.
 */
export function stripProtection(
  xml: string,
  elements: Rule['elements'],
): { xml: string; removed: number } {
  const names = Object.keys(elements).join('|');
  // An element, with any namespace prefix, either closed in place (<a ... />)
  // or with a separate closing tag. Quoted attribute values may hold ">" or "/".
  const pattern = new RegExp(
    `<((?:[A-Za-z_][\\w.-]*:)?(${names}))(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)(?:/>|>[\\s\\S]*?</\\1\\s*>)`,
    'g',
  );
  let removed = 0;
  const out = xml.replace(pattern, (whole: string, _name: string, local: string, attrs: string) => {
    if (!elements[local]?.(attributesOf(attrs))) return whole;
    removed += 1;
    return '';
  });
  return { xml: out, removed };
}

/**
 * Text of an XML part, and the way back to bytes. Parts are UTF-8 in practice
 * and are read one byte per character, so that turning the text back into
 * bytes reproduces everything that was not removed exactly. UTF-16, which the
 * format also allows, is handled for completeness.
 */
export function decode(bytes: Uint8Array): { text: string; encode(text: string): Uint8Array } {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf16 = buffer.length >= 2 && buffer.length % 2 === 0;
  if (utf16 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return {
      text: buffer.subarray(2).toString('utf16le'),
      encode: (text) => Buffer.concat([buffer.subarray(0, 2), Buffer.from(text, 'utf16le')]),
    };
  }
  if (utf16 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return {
      text: Buffer.from(buffer.subarray(2)).swap16().toString('utf16le'),
      encode: (text) =>
        Buffer.concat([buffer.subarray(0, 2), Buffer.from(text, 'utf16le').swap16()]),
    };
  }
  return {
    text: buffer.toString('latin1'),
    encode: (text) => Buffer.from(text, 'latin1'),
  };
}

export interface EditProtection {
  /** How many protecting elements were found and removed. */
  removed: number;
  /** The file without them. Absent when there was nothing to remove. */
  bytes?: Uint8Array;
}

/**
 * Looks inside a modern Office file for edit protection and, if there is any,
 * returns a copy of the file without it. Throws when the bytes are not a
 * readable ZIP package.
 */
export async function removeEditProtection(
  packageBytes: Uint8Array,
  signal: AbortSignal,
): Promise<EditProtection> {
  const reader = new ZipReader(new Uint8ArrayReader(packageBytes));
  try {
    const entries = await reader.getEntries();

    // Pass 1: read only the parts that can hold protection.
    const edited = new Map<Entry, Uint8Array>();
    let removed = 0;
    for (const entry of entries) {
      if (entry.directory || entry.encrypted || entry.uncompressedSize > MAX_PART_BYTES) continue;
      const rule = RULES.find((candidate) => candidate.part.test(entry.filename));
      if (!rule) continue;
      throwIfAborted(signal);
      const { text, encode } = decode(await entry.getData(new Uint8ArrayWriter(), { signal }));
      const result = stripProtection(text, rule.elements);
      if (result.removed === 0) continue;
      edited.set(entry, encode(result.xml));
      removed += result.removed;
    }
    if (removed === 0) return { removed: 0 };
    return { removed, bytes: await repackage(reader, entries, edited, signal) };
  } finally {
    await reader.close().catch(() => undefined);
  }
}

/**
 * The same package, in the same order, with the parts in `edited` replaced.
 * Written the plainest way a ZIP can be (sizes in the headers, no extra
 * fields), which is how Office writes its own files and what it reads most
 * readily. Every other part is copied as it is, still compressed.
 */
export async function repackage(
  reader: ZipReader<unknown>,
  entries: readonly Entry[],
  edited: ReadonlyMap<Entry, Uint8Array>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    keepOrder: true,
    extendedTimestamp: false,
    dataDescriptor: false,
  });
  for (const entry of entries) {
    throwIfAborted(signal);
    const common = {
      lastModDate: entry.lastModDate,
      comment: entry.comment,
      externalFileAttributes: entry.externalFileAttributes,
      internalFileAttributes: entry.internalFileAttributes,
      msDosCompatible: entry.msDosCompatible,
      signal,
    };
    if (entry.directory) {
      await writer.add(entry.filename, undefined, { ...common, directory: true });
      continue;
    }
    const replacement = edited.get(entry);
    if (replacement) {
      await writer.add(entry.filename, new Uint8ArrayReader(replacement), {
        ...common,
        level: entry.compressionMethod === 0 ? 0 : 6,
      });
      continue;
    }
    // Everything else is copied still compressed: nothing to redo, nothing to get wrong.
    const compressed = await entry.getData(new Uint8ArrayWriter(), { passThrough: true, signal });
    await writer.add(entry.filename, new Uint8ArrayReader(compressed), {
      ...common,
      passThrough: true,
      compressionMethod: entry.compressionMethod,
      uncompressedSize: entry.uncompressedSize,
      crc32: entry.crc32,
      encrypted: entry.encrypted,
    });
  }
  return writer.close(reader.comment);
}
