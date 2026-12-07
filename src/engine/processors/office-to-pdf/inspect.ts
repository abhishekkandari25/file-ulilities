import { open, readFile } from 'node:fs/promises';
import { TextDecoder } from 'node:util';
import { configure, Uint8ArrayReader, ZipReader, type Entry, type Reader } from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import type { Outcome } from '@shared/engine-protocol';
import { throwIfAborted } from '../../lib/errors';
import { FileReader } from '../../lib/zip-io';
import { BUILT_IN } from '../unlock/office';
import {
  classifyField,
  classifyTarget,
  rtfGroup,
  rtfPlainText,
  UnsafeXml,
  WordFieldReader,
  XmlTokenizer,
  type XmlTag,
  type XmlToken,
} from './links';

configure({ useWebWorkers: false });

// Everything that is decided about a file before LibreOffice is started: what
// it really is (whatever its name says), whether it has a password, and
// whether it links to another computer. LibreOffice is never handed a file
// that has a password (it must never sit waiting for one), nor one that would
// make it reach out to another computer.

export type Inspection =
  /** To convert; `content` is what to give LibreOffice instead of the file, when set. */
  { ok: true; content?: Uint8Array } | { ok: false; outcome: Outcome };

export const LOCKED: Outcome = {
  status: 'skipped',
  code: 'password-protected',
  detail: 'Has a password. Unlock it first.',
};

export const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a Word, PowerPoint or OpenDocument file.',
};

const NOT_OFFICE: Outcome = {
  status: 'failed',
  code: 'unsupported',
  detail: 'Not a Word, PowerPoint or OpenDocument file.',
};

const HIDDEN: Outcome = {
  status: 'failed',
  code: 'unsafe',
  detail:
    'It is put together in a way that can hide where its links lead, so it was not converted.',
};

const unsupported = (detail: string): Outcome => ({
  status: 'failed',
  code: 'unsupported',
  detail,
});

/** What a link to another computer is reported as. The address is shown, shortened. */
function linksElsewhere(target: string): Outcome {
  // eslint-disable-next-line no-control-regex
  const shown = target.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const short = shown.length > 80 ? `${shown.slice(0, 77)}…` : shown;
  return {
    status: 'failed',
    code: 'unsafe',
    detail: `It links to a file on another computer (${short}), so it was not converted: opening it would reach out to that computer.`,
  };
}

const MB = 1024 * 1024;

export const INSPECT_LIMITS = {
  /** Parts in one package. Real documents have hundreds at most. */
  parts: 50_000,
  /** What is unpacked to be read, all parts together. */
  unpackedBytes: 2048 * MB,
  /** Small parts read whole: `mimetype`, the content types, the manifest. */
  smallPartBytes: 16 * MB,
} as const;

const TOO_MANY_PARTS: Outcome = {
  status: 'failed',
  code: 'too-large',
  detail: `It holds more parts than this tool reads (${INSPECT_LIMITS.parts.toLocaleString('en-GB')}).`,
};
const UNPACKS_TOO_LARGE: Outcome = {
  status: 'failed',
  code: 'too-large',
  detail: 'It unpacks to more than this tool reads (2 GB).',
};

// ── What a file is ───────────────────────────────────────────────────────

const startsWith = (bytes: Uint8Array, prefix: readonly number[]): boolean =>
  prefix.every((byte, index) => bytes[index] === byte);

const ZIP = [0x50, 0x4b, 0x03, 0x04];
/** The container of the Office 97–2003 formats, and of any encrypted Office 2007+ file. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const RTF = [...'{\\rtf'].map((char) => char.charCodeAt(0));
const PDF = [...'%PDF-'].map((char) => char.charCodeAt(0));

async function readHead(path: string, bytes: number): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const buffer = new Uint8Array(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Looks at a file before it is converted. `size` is its size in bytes, which
 * the caller has already checked against the tool's limit.
 */
export async function inspectOfficeFile(
  path: string,
  size: number,
  signal: AbortSignal,
): Promise<Inspection> {
  if (size === 0) return { ok: false, outcome: unsupported('This file is empty.') };
  const head = await readHead(path, 16);
  if (startsWith(head, ZIP)) {
    const handle = await open(path, 'r');
    try {
      return await inspectPackage(new FileReader(handle, size), signal);
    } finally {
      await handle.close();
    }
  }
  if (startsWith(head, COMPOUND_FILE)) return inspectCompoundFile(path, signal);
  if (startsWith(head, RTF)) return inspectRtf(path, signal);
  if (startsWith(head, PDF)) return { ok: false, outcome: unsupported('This is already a PDF.') };
  return { ok: false, outcome: NOT_OFFICE };
}

// ── Office 97–2003, and encrypted files ─────────────────────────────────

/**
 * An old-format document, or a modern one wrapped in encryption. Office
 * encrypts some files with a password of its own that it never asks for;
 * those are decrypted here and converted. Any other password means the file
 * is not converted.
 *
 * The old binary formats are not read for links: what they hold cannot be
 * told apart reliably without reading them as Word or PowerPoint does.
 */
async function inspectCompoundFile(path: string, signal: AbortSignal): Promise<Inspection> {
  const bytes = await readFile(path);
  let encrypted: boolean;
  try {
    encrypted = officeCrypto.isEncrypted(bytes);
  } catch {
    return { ok: false, outcome: DAMAGED };
  }
  if (!encrypted) return { ok: true };

  for (const password of BUILT_IN) {
    throwIfAborted(signal);
    let content: Uint8Array;
    try {
      content = new Uint8Array(await officeCrypto.decrypt(bytes, { password }));
    } catch (error) {
      // Only the library's own wording is looked at; nothing of it is shown.
      const message = error instanceof Error ? error.message : '';
      if (/password is incorrect/i.test(message)) continue;
      // A kind of encryption the library cannot open still means a password.
      if (/not supported|unsupported|unrecognized|unknown cipher/i.test(message)) {
        return { ok: false, outcome: LOCKED };
      }
      return { ok: false, outcome: DAMAGED };
    }
    if (!startsWith(content, ZIP)) {
      // An old-format file under that password. Anything else means it did not really work.
      return startsWith(content, COMPOUND_FILE)
        ? { ok: true, content }
        : { ok: false, outcome: LOCKED };
    }
    const inside = await inspectPackage(new Uint8ArrayReader(content), signal);
    return inside.ok ? { ok: true, content } : inside;
  }
  return { ok: false, outcome: LOCKED };
}

// ── Packages (OpenDocument, and Office 2007+) ───────────────────────────

type FileEntry = Exclude<Entry, { directory: true }>;

class SizeLie extends Error {}
class TooMuch extends Error {}

/** How the text of an XML part is written, from its first bytes; null when this reader will not follow it. */
function encodingOf(first: Uint8Array): string | null {
  if (
    startsWith(first, [0x00, 0x00, 0xfe, 0xff]) ||
    startsWith(first, [0xff, 0xfe, 0x00, 0x00]) ||
    startsWith(first, [0x00, 0x00, 0x00, 0x3c]) ||
    startsWith(first, [0x3c, 0x00, 0x00, 0x00]) ||
    // EBCDIC's "<?xm".
    startsWith(first, [0x4c, 0x6f, 0xa7, 0x94])
  ) {
    return null;
  }
  if (startsWith(first, [0xff, 0xfe]) || startsWith(first, [0x3c, 0x00, 0x3f, 0x00])) {
    return 'utf-16le';
  }
  if (startsWith(first, [0xfe, 0xff]) || startsWith(first, [0x00, 0x3c, 0x00, 0x3f])) {
    return 'utf-16be';
  }
  return 'utf-8';
}

/** Reads packages, counting everything it unpacks against one budget. */
class PackageReader {
  private unpacked = 0;

  constructor(private readonly signal: AbortSignal) {}

  /**
   * Hands a part's text on as it is unpacked. Throws `SizeLie` if it unpacks
   * to more than it says, `TooMuch` past the budget, `UnsafeXml` for a way of
   * writing text this reader will not follow.
   */
  async text(entry: FileEntry, onText: (text: string) => void): Promise<void> {
    const declared = entry.uncompressedSize;
    this.unpacked += declared;
    if (this.unpacked > INSPECT_LIMITS.unpackedBytes) throw new TooMuch();
    let decoder: TextDecoder | null = null;
    let written = 0;
    // What the stream threw: the unpacking reports it as an error of its own.
    let failure: unknown = null;
    const guarded =
      <A extends unknown[]>(step: (...args: A) => void) =>
      (...args: A): void => {
        try {
          step(...args);
        } catch (error) {
          failure ??= error;
          throw error;
        }
      };
    try {
      await entry.getData(
        new WritableStream<Uint8Array>({
          write: guarded((chunk: Uint8Array) => {
            written += chunk.length;
            if (written > declared) throw new SizeLie();
            if (!decoder) {
              const encoding = encodingOf(chunk);
              if (!encoding) throw new UnsafeXml();
              decoder = new TextDecoder(encoding);
            }
            onText(decoder.decode(chunk, { stream: true }));
          }),
          close: guarded(() => {
            if (decoder) onText(decoder.decode());
          }),
        }),
        { signal: this.signal, checkCrc32: true },
      );
    } catch (error) {
      throw failure ?? error;
    }
    if (written !== declared) throw new SizeLie();
  }

  /** A small part's whole text, or null when it is larger than `maxBytes`. */
  async small(entry: FileEntry, maxBytes: number): Promise<string | null> {
    if (entry.uncompressedSize > maxBytes) return null;
    let text = '';
    await this.text(entry, (piece) => {
      text += piece;
    });
    return text;
  }

  /** A part's XML, token by token. */
  async xml(entry: FileEntry, onToken: (token: XmlToken) => void): Promise<void> {
    const tokenizer = new XmlTokenizer(onToken);
    await this.text(entry, (piece) => tokenizer.push(piece));
  }
}

const partName = (entry: Entry): string => entry.filename.replace(/^\/+/, '').toLowerCase();

async function inspectPackage(source: Reader<unknown>, signal: AbortSignal): Promise<Inspection> {
  const zip = new ZipReader(source);
  try {
    let entries: Entry[];
    try {
      entries = await zip.getEntries();
    } catch {
      return { ok: false, outcome: DAMAGED };
    }
    if (entries.length > INSPECT_LIMITS.parts) return { ok: false, outcome: TOO_MANY_PARTS };
    const files = entries.filter((entry): entry is FileEntry => !entry.directory);
    // A part protected inside the ZIP itself, or packed in a way Office never
    // uses, is not something LibreOffice opens either.
    if (
      files.some(
        (entry) =>
          entry.encrypted || (entry.compressionMethod !== 0 && entry.compressionMethod !== 8),
      )
    ) {
      return { ok: false, outcome: DAMAGED };
    }
    const reader = new PackageReader(signal);
    const find = (name: string) => files.find((entry) => partName(entry) === name);

    try {
      const mimetype = find('mimetype');
      if (mimetype) return await inspectOpenDocument(mimetype, files, reader, find);
      const types = find('[content_types].xml');
      if (types) return await inspectOfficeOpenXml(types, files, reader);
      return { ok: false, outcome: unsupported('This is a ZIP archive, not a document.') };
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof UnsafeXml) return { ok: false, outcome: HIDDEN };
      if (error instanceof TooMuch) return { ok: false, outcome: UNPACKS_TOO_LARGE };
      return { ok: false, outcome: DAMAGED };
    }
  } finally {
    await zip.close().catch(() => undefined);
  }
}

/** Document kinds of OpenDocument, by the `mimetype` a package starts with. */
const OPEN_DOCUMENT: Record<string, 'document' | 'presentation' | string> = {
  'application/vnd.oasis.opendocument.text': 'document',
  'application/vnd.oasis.opendocument.text-template': 'document',
  'application/vnd.oasis.opendocument.text-master': 'document',
  'application/vnd.oasis.opendocument.text-master-template': 'document',
  'application/vnd.oasis.opendocument.text-web': 'document',
  'application/vnd.oasis.opendocument.presentation': 'presentation',
  'application/vnd.oasis.opendocument.presentation-template': 'presentation',
  'application/vnd.oasis.opendocument.spreadsheet': 'a spreadsheet',
  'application/vnd.oasis.opendocument.spreadsheet-template': 'a spreadsheet',
  'application/vnd.oasis.opendocument.graphics': 'a drawing',
  'application/vnd.oasis.opendocument.graphics-template': 'a drawing',
  'application/vnd.oasis.opendocument.formula': 'a formula',
  'application/vnd.oasis.opendocument.chart': 'a chart',
  'application/vnd.oasis.opendocument.base': 'a database',
};

/**
 * Attributes that name something LibreOffice may fetch as a document opens.
 * By name without prefix: a document may give the usual namespaces any
 * prefix it likes.
 */
const FETCHED_ATTRIBUTES = new Set(['href', 'src', 'base', 'data-source', 'image-data']);

/**
 * Elements whose addresses are only followed when someone clicks them, or
 * name a macro: hyperlinks, and event bindings.
 */
const FOLLOWED_ON_CLICK = /^(?:a|event-listener)$/;

/** The first address in a tag that leads to another computer, or null. */
function elsewhereIn(tag: XmlTag): string | null {
  if (FOLLOWED_ON_CLICK.test(tag.local)) return null;
  for (const { local, value } of tag.attributes) {
    if (FETCHED_ATTRIBUTES.has(local) && classifyTarget(value) === 'elsewhere') return value;
  }
  return null;
}

async function inspectOpenDocument(
  mimetype: FileEntry,
  files: readonly FileEntry[],
  reader: PackageReader,
  find: (name: string) => FileEntry | undefined,
): Promise<Inspection> {
  const type = (await reader.small(mimetype, 256))?.trim() ?? '';
  const kind = OPEN_DOCUMENT[type];
  if (!kind) return { ok: false, outcome: NOT_OFFICE };
  if (kind !== 'document' && kind !== 'presentation') {
    return { ok: false, outcome: unsupported(`This is ${kind}, not a document or presentation.`) };
  }

  // A password: the manifest says how each encrypted part is encrypted; the
  // newer whole-package encryption keeps everything in one part.
  if (find('encrypted-package')) return { ok: false, outcome: LOCKED };
  const manifest = find('meta-inf/manifest.xml');
  if (manifest) {
    if (manifest.uncompressedSize > INSPECT_LIMITS.smallPartBytes)
      return { ok: false, outcome: DAMAGED };
    let encrypted = false;
    await reader.xml(manifest, (token) => {
      if ('tag' in token && token.tag.local === 'encryption-data') encrypted = true;
    });
    if (encrypted) return { ok: false, outcome: LOCKED };
  }

  for (const entry of files) {
    const name = partName(entry);
    if (entry === manifest || !name.endsWith('.xml')) continue;
    let found: string | null = null;
    await reader.xml(entry, (token) => {
      if (!found && 'tag' in token) found = elsewhereIn(token.tag);
    });
    if (found) return { ok: false, outcome: linksElsewhere(found) };
  }
  return { ok: true };
}

const WORD =
  /wordprocessingml\.(?:document|template)\.main\+xml|ms-word\.(?:document|template)\.macroEnabled(?:Template)?\.main\+xml/i;
const POWERPOINT =
  /presentationml\.(?:presentation|slideshow|template)\.main\+xml|ms-powerpoint\.(?:presentation|slideshow|template)\.macroEnabled\.main\+xml/i;
const EXCEL = /spreadsheetml\.|ms-excel\./i;

/**
 * Relationships LibreOffice does not fetch, whatever they point at: links to
 * follow on a click, and the template a Word document was made from (which
 * it only records; checked with a web address, which it never requested).
 */
const NOT_FETCHED = /\/(?:hyperlink|attachedTemplate)$/i;

async function inspectOfficeOpenXml(
  types: FileEntry,
  files: readonly FileEntry[],
  reader: PackageReader,
): Promise<Inspection> {
  const declared = await reader.small(types, INSPECT_LIMITS.smallPartBytes);
  if (declared === null) return { ok: false, outcome: DAMAGED };
  if (!WORD.test(declared) && !POWERPOINT.test(declared)) {
    return {
      ok: false,
      outcome: EXCEL.test(declared)
        ? unsupported('This is a spreadsheet, not a document or presentation.')
        : NOT_OFFICE,
    };
  }

  for (const entry of files) {
    const name = partName(entry);
    const relationships = name.endsWith('.rels');
    if (!relationships && !name.endsWith('.xml')) continue;
    const fields = name.startsWith('word/') ? new WordFieldReader() : null;
    let found: string | null = null;
    await reader.xml(entry, (token) => {
      fields?.push(token);
      if (found || !('tag' in token)) return;
      const { tag } = token;
      if (relationships && tag.local === 'Relationship') {
        const value = (local: string) => tag.attributes.find((a) => a.local === local)?.value;
        const target = value('Target') ?? '';
        if (!NOT_FETCHED.test(value('Type') ?? '') && classifyTarget(target) === 'elsewhere') {
          found = target;
        }
        return;
      }
      found = elsewhereIn(tag);
    });
    if (found) return { ok: false, outcome: linksElsewhere(found) };
    for (const instruction of fields?.finish() ?? []) {
      if (classifyField(instruction) === 'elsewhere') {
        return { ok: false, outcome: linksElsewhere(instruction.trim()) };
      }
    }
  }
  return { ok: true };
}

// ── RTF ──────────────────────────────────────────────────────────────────

/** How far past a field's start its instruction is looked for. */
const RTF_FIELD_CHARS = 64 * 1024;
const RTF_CHUNK_BYTES = MB;

/**
 * RTF is text: its fields (`{\*\fldinst INCLUDEPICTURE "…"}`) are read as it
 * streams past, a window at a time, so a large file is never held whole.
 */
async function inspectRtf(path: string, signal: AbortSignal): Promise<Inspection> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(RTF_CHUNK_BYTES);
    let window = '';
    let searchFrom = 0;
    let position = 0;
    for (;;) {
      throwIfAborted(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      position += bytesRead;
      const ended = bytesRead === 0;
      window += buffer.toString('latin1', 0, bytesRead);

      // A field is looked at only once its instruction is all in the window.
      const limit = ended ? window.length : window.length - RTF_FIELD_CHARS;
      const pattern = /\\fldinst/g;
      pattern.lastIndex = searchFrom;
      let match: RegExpExecArray | null;
      searchFrom = Math.max(searchFrom, limit);
      while ((match = pattern.exec(window)) !== null) {
        if (match.index >= limit) {
          searchFrom = match.index;
          break;
        }
        const start = window.lastIndexOf('{', match.index);
        const group = start >= 0 ? rtfGroup(window, start) : null;
        const instruction = rtfPlainText(
          group ?? window.slice(match.index, match.index + RTF_FIELD_CHARS),
        );
        if (classifyField(instruction) === 'elsewhere') {
          return { ok: false, outcome: linksElsewhere(instruction.trim()) };
        }
      }
      if (ended) break;
      const cut = Math.max(0, searchFrom - RTF_FIELD_CHARS);
      window = window.slice(cut);
      searchFrom -= cut;
    }
    return { ok: true };
  } finally {
    await handle.close();
  }
}
