/**
 * What happened when one archive was unpacked. Both engines (the app's own,
 * for ZIP, and the 7-Zip add-on) return this; one place turns it into what
 * the list shows.
 */
export type ExtractResult =
  /**
   * Everything was unpacked into the folder. `renamed`: some names held
   * characters Windows cannot use. `numbered`: some names were taken twice
   * (ignoring case) and were numbered.
   */
  | { kind: 'extracted'; files: number; bytes: number; renamed: boolean; numbered: boolean }
  /**
   * Some of it is encrypted, and `tried` passwords did not open all of it
   * (0: none was given). Nothing was kept.
   */
  | { kind: 'wrong-password'; tried: number }
  /** It tries to write outside its folder, holds links, or lies about its size. */
  | { kind: 'unsafe'; reason: string }
  /** It would not fit on the disk. */
  | { kind: 'no-space'; needed: number; free: number }
  /** Damaged, or not an archive. */
  | { kind: 'unreadable'; reason: string }
  /** Packed in a way that cannot be unpacked here. */
  | { kind: 'unsupported'; reason: string }
  /** It needs the 7-Zip add-on, which is not installed. */
  | { kind: 'addon-missing'; reason?: string };

/** Ways the work reaches outside the processor, replaceable in tests. */
export interface ExtractDeps {
  /** Bytes free for this user on the disk that holds `dir`. */
  freeBytes(dir: string): Promise<number>;
}

/** More files than any real archive has; a prank archive is refused before it starts. */
export const MAX_ENTRIES = 1_000_000;

export const ESCAPES =
  'Some names in it lead outside the folder it would be unpacked into, which is how a harmful archive overwrites other files. Nothing was unpacked.';
export const LINKS =
  'It holds links to other files, which are not unpacked here: a link can lead outside its folder. Nothing was unpacked.';
export const SIZE_LIE =
  'Its files unpack to more than the archive says, which is how a “zip bomb” fills a disk. Nothing was kept.';
export const TOO_MANY = 'It holds more than a million files, more than this app unpacks.';
