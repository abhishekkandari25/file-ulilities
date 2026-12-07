// Where a document's links lead.
//
// LibreOffice is kept off the web by its profile (see `profile.ts`): every web
// address goes to a proxy that is nowhere. That does not cover a path to a
// file on another computer (`\\server\share\picture.png`, `smb://…`), which
// Windows and LibreOffice open as a file, logging in to that computer as the
// user. So documents are read before LibreOffice is started, and one that
// links to another computer is not converted.
//
// Only what LibreOffice may fetch as a document opens is looked at: pictures,
// objects, sections, templates, fonts. Hyperlinks (which are only followed if
// someone clicks them in the PDF) are not.

export type TargetKind =
  /** Inside the document, on this computer, or relative to the document. */
  | 'local'
  /** A web address: it goes to the proxy that is nowhere. */
  | 'web'
  /** Another computer, or a kind of address that could be one. */
  | 'elsewhere';

const WEB_SCHEMES = new Set(['http', 'https', 'ftp']);

/** Addresses that are not files anywhere: they name a part of the document, a macro, an email. */
const NOT_FILES = new Set([
  'mailto',
  'tel',
  'data',
  'cid',
  'about',
  'macro',
  'javascript',
  'vnd.sun.star.script',
  'vnd.sun.star.graphicobject',
  'vnd.sun.star.package',
]);

const NETWORK_PATH = /^[\\/]{2}/;

function kindOf(raw: string): TargetKind {
  // eslint-disable-next-line no-control-regex
  const value = raw.replace(/^[\s\u0000-\u001f]+/, '');
  if (NETWORK_PATH.test(value)) return 'elsewhere';
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (!scheme) return 'local';
  // A drive letter: "C:\…".
  if (scheme.length === 1) return 'local';
  if (scheme === 'file') {
    const rest = value.slice('file:'.length);
    if (!NETWORK_PATH.test(rest)) return 'local';
    const after = rest.slice(2);
    // "file:///C:/…" has no computer named; "file:////server/…" names one by its path.
    if (/^[\\/]/.test(after)) return NETWORK_PATH.test(after) ? 'elsewhere' : 'local';
    const host = /^[^\\/?#]*/.exec(after)?.[0] ?? '';
    return host.toLowerCase() === 'localhost' ? 'local' : 'elsewhere';
  }
  if (WEB_SCHEMES.has(scheme)) return 'web';
  if (NOT_FILES.has(scheme)) return 'local';
  // WebDAV, SMB, NFS, SFTP, CMIS and anything not known.
  return 'elsewhere';
}

function percentDecoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const RANK: Record<TargetKind, number> = { local: 0, web: 1, elsewhere: 2 };

/** The worst of the kinds of several readings of an address. */
const worst = (kinds: readonly TargetKind[]): TargetKind =>
  kinds.reduce<TargetKind>((a, b) => (RANK[b] > RANK[a] ? b : a), 'local');

/**
 * Where an address leads. It is read as written and percent-decoded, and the
 * worse of the two counts, so that an encoded path cannot slip by.
 */
export function classifyTarget(raw: string): TargetKind {
  return worst([kindOf(raw), kindOf(percentDecoded(raw))]);
}

// ── XML ─────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** An attribute's value with XML's character references undone. */
export function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

export interface XmlTag {
  /** The element's name without its prefix ("image" for `draw:image`); "" for an end tag. */
  local: string;
  /** Its attributes by name without prefix, values decoded. A name may repeat with prefixes. */
  attributes: { local: string; value: string }[];
}

export type XmlToken = { tag: XmlTag } | { text: string };

/** Raised for XML this reader will not follow: entity definitions can hide what a value says. */
export class UnsafeXml extends Error {}

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

function parseTag(source: string): XmlTag {
  if (source.startsWith('</')) return { local: '', attributes: [] };
  const name = /^<([^\s/>]+)/.exec(source)?.[1] ?? '';
  const attributes: XmlTag['attributes'] = [];
  for (const match of source.matchAll(/([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes.push({
      local: localName(match[1]!),
      value: decodeXmlText(match[2] ?? match[3] ?? ''),
    });
  }
  return { local: localName(name), attributes };
}

const TAG_STOP = /["'>]/g;

/** Where a tag that starts at `from` ends (its `>`), quotes respected; -1 if not in `text` yet. */
function tagEnd(text: string, from: number): number {
  let at = from + 1;
  for (;;) {
    TAG_STOP.lastIndex = at;
    const index = TAG_STOP.exec(text)?.index;
    if (index === undefined) return -1;
    const char = text[index]!;
    if (char === '>') return index;
    const close = text.indexOf(char, index + 1);
    if (close < 0) return -1;
    at = close + 1;
  }
}

/** Quoted values in a declaration, such as the file a document type names. */
const quotedIn = (text: string): string[] =>
  [...text.matchAll(/"([^"]*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2] ?? '');

const CDATA_OPEN = '<![CDATA[';

/** Longest a single tag (or comment, or declaration) may be before the file is called damaged. */
const MAX_TAG_CHARS = 8 * 1024 * 1024;

/**
 * Reads XML a piece at a time, as it is unpacked, and hands on its tags and the
 * text between them, in order. Comments and processing instructions are
 * skipped whole (they may hold quotes and `>` that would otherwise mislead);
 * CDATA is text. A document type that defines entities is refused.
 */
export class XmlTokenizer {
  private carry = '';

  constructor(private readonly emit: (token: XmlToken) => void) {}

  push(chunk: string): void {
    let text = this.carry + chunk;
    let at = 0;
    for (;;) {
      const open = text.indexOf('<', at);
      if (open < 0) {
        if (at < text.length) this.emit({ text: text.slice(at) });
        text = '';
        at = 0;
        break;
      }
      if (open > at) this.emit({ text: text.slice(at, open) });
      at = open;

      const rest = text.slice(open, open + 9);
      let end: number;
      if (rest.startsWith('<!--')) {
        end = text.indexOf('-->', open + 4);
        if (end >= 0) end += 2;
      } else if (rest.startsWith('<![CDATA[')) {
        end = text.indexOf(']]>', open + 9);
        if (end >= 0) {
          this.emit({ text: text.slice(open + 9, end) });
          end += 2;
        }
      } else if (rest.startsWith('<?')) {
        end = text.indexOf('?>', open + 2);
        if (end >= 0) end += 1;
      } else if (rest.length < 9 && (CDATA_OPEN.startsWith(rest) || '<!--'.startsWith(rest))) {
        // Too little has arrived to tell a comment or CDATA from a document type.
        end = -1;
      } else if (rest.startsWith('<!')) {
        // A document type: refused if it defines anything, or names a file on
        // another computer; skipped otherwise.
        end = tagEnd(text, open);
        const declaration = text.slice(open, end >= 0 ? end : undefined);
        if (/<!ENTITY|\[/i.test(declaration)) throw new UnsafeXml();
        if (end >= 0 && quotedIn(declaration).some((v) => classifyTarget(v) === 'elsewhere')) {
          throw new UnsafeXml();
        }
      } else {
        end = tagEnd(text, open);
        if (end >= 0) this.emit({ tag: parseTag(text.slice(open, end + 1)) });
      }
      if (end < 0) break;
      at = end + 1;
    }
    this.carry = text.slice(at);
    if (this.carry.length > MAX_TAG_CHARS) throw new UnsafeXml();
  }

  /** Whether what was pushed ended cleanly, outside any tag. */
  get finished(): boolean {
    return this.carry.length === 0;
  }
}

// ── Fields (Word and RTF) ───────────────────────────────────────────────

/** Fields that bring in a file as the document opens or is laid out. */
const FETCHING_FIELDS = new Set([
  'INCLUDEPICTURE',
  'INCLUDETEXT',
  'INCLUDE',
  'IMPORT',
  'LINK',
  'DDE',
  'DDEAUTO',
  'EMBED',
]);

/**
 * The worst place a field instruction (`INCLUDEPICTURE "…" \d`) leads to.
 * Field codes write a backslash as two; the code is read both as written and
 * with that undone, and the worse counts.
 */
export function classifyField(instruction: string): TargetKind {
  const words = instruction.trim().split(/\s+/);
  const name = (words[0] ?? '').toUpperCase();
  if (!FETCHING_FIELDS.has(name)) return 'local';
  const body = instruction.trim().slice(words[0]!.length);
  const parts: string[] = [];
  for (const match of body.matchAll(/"([^"]*)"|(\S+)/g)) parts.push(match[1] ?? match[2] ?? '');
  const kinds: TargetKind[] = [];
  for (const part of parts) {
    kinds.push(classifyTarget(part), classifyTarget(part.replace(/\\\\/g, '\\')));
  }
  return worst(kinds);
}

/**
 * Follows a Word document's XML (one part) and reports every field
 * instruction in it: those split across several runs are put back together.
 */
export class WordFieldReader {
  private readonly stack: { code: string; open: boolean }[] = [];
  private inInstruction = false;
  readonly instructions: string[] = [];

  push(token: XmlToken): void {
    if ('text' in token) {
      // Kept as written until the field ends: a reference may be split between pieces.
      const field = this.stack.at(-1);
      if (this.inInstruction && field?.open) field.code += token.text;
      return;
    }
    const { local, attributes } = token.tag;
    if (local === 'instrText' || local === 'delInstrText') {
      this.inInstruction = true;
      return;
    }
    if (local === '') {
      this.inInstruction = false;
      return;
    }
    if (local === 'fldSimple') {
      const instruction = attributes.find((a) => a.local === 'instr')?.value;
      if (instruction) this.instructions.push(instruction);
      return;
    }
    if (local !== 'fldChar') return;
    const type = attributes.find((a) => a.local === 'fldCharType')?.value;
    if (type === 'begin') this.stack.push({ code: '', open: true });
    else if (type === 'separate') {
      const field = this.stack.at(-1);
      if (field) field.open = false;
    } else if (type === 'end') {
      const field = this.stack.pop();
      if (field) this.instructions.push(decodeXmlText(field.code));
    }
  }

  /** Fields left open when the part ended still count. */
  finish(): string[] {
    for (const field of this.stack.splice(0)) this.instructions.push(decodeXmlText(field.code));
    return this.instructions;
  }
}

/**
 * The text of a piece of RTF: control words dropped, groups flattened, and
 * escaped characters (`\\`, `\'5c`, `\u92?`) turned back into themselves.
 */
export function rtfPlainText(source: string): string {
  let out = '';
  let skip = 0;
  for (let at = 0; at < source.length;) {
    const char = source[at]!;
    if (char === '{' || char === '}' || char === '\r' || char === '\n') {
      at += 1;
      continue;
    }
    if (char !== '\\') {
      if (skip > 0) skip -= 1;
      else out += char;
      at += 1;
      continue;
    }
    const next = source[at + 1] ?? '';
    if (next === '\\' || next === '{' || next === '}') {
      out += next;
      at += 2;
    } else if (next === "'") {
      const code = Number.parseInt(source.slice(at + 2, at + 4), 16);
      if (skip > 0) skip -= 1;
      else if (Number.isFinite(code)) out += String.fromCharCode(code);
      at += 4;
    } else {
      const word = /^\\([a-z]+)(-?\d+)? ?/i.exec(source.slice(at));
      if (!word) {
        at += 2;
        continue;
      }
      if (word[1] === 'u' && word[2] !== undefined) {
        const code = Number.parseInt(word[2], 10);
        out += String.fromCharCode(code < 0 ? code + 65536 : code);
        // The character that stands in for it in older readers follows.
        skip = 1;
      }
      at += word[0].length;
    }
  }
  return out;
}

/** From an opening `{` at `from`, the whole group, or null if it does not end within `text`. */
export function rtfGroup(text: string, from: number): string | null {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\') {
      at += 1;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(from, at + 1);
    }
  }
  return null;
}
