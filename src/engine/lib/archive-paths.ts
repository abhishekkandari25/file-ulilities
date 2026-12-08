import type { Entry } from '@zip.js/zip.js';

// Where the entries of an archive may be written. Nothing about an archive is
// trusted: a name can try to climb out of the folder it is unpacked into, be
// absolute, or be spelled in a way Windows would silently read differently.

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
// Control characters, and characters Windows gives a meaning to.
// eslint-disable-next-line no-control-regex
const NOT_ON_WINDOWS = /[\u0000-\u001f<>:"|?*]/;
const EVERY_NOT_ON_WINDOWS = new RegExp(NOT_ON_WINDOWS.source, 'g');

/**
 * The path an entry may be written to, relative to the destination and with
 * forward slashes, or null if its name must not be trusted: absolute, climbing
 * out with "..", or spelled in a way Windows would silently read differently.
 * Used for the app's own add-ons, where any oddity is a reason to refuse.
 */
export function safeRelativePath(name: string): string | null {
  const slashed = name.replace(/\\/g, '/');
  if (slashed === '' || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split('/');
  if (parts[parts.length - 1] === '') parts.pop(); // a folder's own entry ends in "/"
  if (parts.length === 0) return null;
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return null;
    if (NOT_ON_WINDOWS.test(part)) return null;
    if (part.endsWith(' ') || part.endsWith('.')) return null;
    if (RESERVED.test(part)) return null;
  }
  return parts.join('/');
}

/** Unix archives mark a symbolic link in the file-type bits of an entry's mode. */
export function isLink(entry: Entry): boolean {
  const madeOnUnix = entry.versionMadeBy >> 8 === 3;
  return madeOnUnix && ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
}

export type UserEntryPath =
  /** `renamed`: a character or name Windows cannot hold was replaced. */
  | { kind: 'ok'; parts: string[]; renamed: boolean }
  /** Absolute, or climbing out of the folder with "..". */
  | { kind: 'escapes' }
  /** Nothing to write ("./" and the like). */
  | { kind: 'empty' };

/** One part of a name, made writable on Windows (and so everywhere). */
function writablePart(part: string): string {
  let fixed = part.replace(EVERY_NOT_ON_WINDOWS, '_');
  // Windows drops trailing dots and spaces without a word; keep them visible.
  fixed = fixed.replace(/[. ]+$/, (tail) => '_'.repeat(tail.length));
  if (RESERVED.test(fixed)) fixed = `_${fixed}`;
  return fixed;
}

/**
 * Where an entry of someone's archive goes, as parts of a path under the
 * destination. Unlike `safeRelativePath`, an odd name is not a reason to
 * refuse: an archive made on a Mac often holds "Icon\r", and one made on Linux
 * may hold a colon. Such characters become "_". A name that leads out of the
 * folder is the one thing that is never written.
 */
export function userEntryPath(name: string): UserEntryPath {
  const slashed = name.replace(/\\/g, '/');
  // "C:/x" is absolute. "a:b.txt" is a name with a colon in it, which becomes
  // "a_b.txt" below like any other colon.
  if (slashed.startsWith('/') || /^[A-Za-z]:(?:\/|$)/.test(slashed)) return { kind: 'escapes' };
  const parts: string[] = [];
  let renamed = false;
  for (const part of slashed.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return { kind: 'escapes' };
    const fixed = writablePart(part);
    if (fixed !== part) renamed = true;
    parts.push(fixed);
  }
  return parts.length === 0 ? { kind: 'empty' } : { kind: 'ok', parts, renamed };
}

/** "photo.jpg" → "photo (2).jpg"; ".env" → ".env (2)". */
export function numberedName(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name} (${n})`;
  return `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

/**
 * Gives every path a place that no other path takes on a file system that
 * ignores case, as Windows and macOS do. Folders spelled differently are one
 * folder; a file that would take the place of another file, or of a folder,
 * is numbered, and so is a folder that would take the place of a file.
 */
export class PathPlanner {
  private readonly files = new Set<string>();
  /** Folder as named in the archive (lower case) → where it really goes. */
  private readonly folders = new Map<string, string>();
  private readonly folderKeys = new Set<string>();

  /** Where a folder goes; creates its parents' places as needed. */
  folder(parts: readonly string[]): string {
    let actual = '';
    let named = '';
    for (const part of parts) {
      named = named === '' ? part.toLowerCase() : `${named}/${part.toLowerCase()}`;
      const known = this.folders.get(named);
      if (known !== undefined) {
        actual = known;
        continue;
      }
      let candidate = actual === '' ? part : `${actual}/${part}`;
      for (let n = 2; this.files.has(candidate.toLowerCase()); n += 1) {
        candidate = `${actual === '' ? '' : `${actual}/`}${numberedName(part, n)}`;
      }
      this.folders.set(named, candidate);
      this.folderKeys.add(candidate.toLowerCase());
      actual = candidate;
    }
    return actual;
  }

  /** Where a file goes, with forward slashes; `numbered` when it had to be renamed. */
  file(parts: readonly string[]): { path: string; numbered: boolean } {
    const dir = this.folder(parts.slice(0, -1));
    const name = parts[parts.length - 1]!;
    const at = (base: string): string => (dir === '' ? base : `${dir}/${base}`);
    let path = at(name);
    let n = 2;
    while (this.files.has(path.toLowerCase()) || this.folderKeys.has(path.toLowerCase())) {
      path = at(numberedName(name, n));
      n += 1;
    }
    this.files.add(path.toLowerCase());
    return { path, numbered: n > 2 };
  }
}
