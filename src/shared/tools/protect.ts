import { z } from 'zod';
import type { ToolManifest } from './types';

/** Which engine puts the password on a file. */
export type ProtectKind = 'pdf' | 'office' | 'office-legacy' | 'zip';

const KIND_BY_EXT: Record<string, ProtectKind> = {
  '.pdf': 'pdf',

  // Office Open XML: Word, Excel and PowerPoint, with their macro-enabled,
  // template and slideshow variants. All are encrypted the same way.
  '.docx': 'office',
  '.docm': 'office',
  '.dotx': 'office',
  '.dotm': 'office',
  '.xlsx': 'office',
  '.xlsm': 'office',
  '.xltx': 'office',
  '.xltm': 'office',
  '.xlsb': 'office',
  '.pptx': 'office',
  '.pptm': 'office',
  '.potx': 'office',
  '.potm': 'office',
  '.ppsx': 'office',
  '.ppsm': 'office',

  // Office 97–2003 formats cannot be encrypted here. They are accepted so that
  // their row can say why, instead of the file being turned away unexplained.
  '.doc': 'office-legacy',
  '.xls': 'office-legacy',
  '.ppt': 'office-legacy',

  '.zip': 'zip',
};

export const PROTECT_INPUT_EXTS: readonly string[] = Object.keys(KIND_BY_EXT);

export function protectKindForExt(ext: string): ProtectKind | undefined {
  return KIND_BY_EXT[ext.toLowerCase()];
}

/**
 * How a ZIP's contents are encrypted. AES-256 is strong, but Windows and
 * macOS cannot open it without extra software; ZipCrypto opens everywhere and
 * is easily broken.
 */
export const ZIP_ENCRYPTIONS = ['aes-256', 'zipcrypto'] as const;
export type ZipEncryption = (typeof ZIP_ENCRYPTIONS)[number];

/**
 * The longest password every format here takes as it is: a PDF reads at most
 * 127 bytes of one, so a longer one would be cut short without a word.
 */
export const MAX_PROTECT_PASSWORD_LENGTH = 127;

/** Why a password cannot be used, or null when it can. */
export function protectPasswordProblem(password: string): string | null {
  if (password === '') return 'Type a password.';
  if (/[\r\n]/.test(password)) return 'A password cannot hold a line break.';
  if (new TextEncoder().encode(password).length > MAX_PROTECT_PASSWORD_LENGTH) {
    return `That password is too long. Use at most ${MAX_PROTECT_PASSWORD_LENGTH} characters (fewer with accented or non-Latin letters).`;
  }
  return null;
}

/**
 * Why a password cannot be put on a ZIP archive, or null when it can.
 *
 * The ZIP format never said how a password's letters become bytes, so only
 * plain ASCII means the same to every program. 7-Zip, for one, refuses to
 * write any other password and does not open zip.js's UTF-8 ones.
 */
export function zipPasswordProblem(password: string): string | null {
  return /^[\x20-\x7e]*$/.test(password)
    ? null
    : 'A ZIP archive’s password can only use English letters, digits, spaces and keyboard symbols: other programs read other letters differently and could never open it.';
}

/**
 * The password itself is not an option: it is a session secret held by the
 * main process and never saved (see `shared/secrets.ts`).
 */
export const ProtectOptionsSchema = z.strictObject({
  zipEncryption: z.enum(ZIP_ENCRYPTIONS).default('aes-256'),
});

export type ProtectOptions = z.infer<typeof ProtectOptionsSchema>;

export const protectManifest: ToolManifest<ProtectOptions> = {
  id: 'protect',
  title: 'Protect',
  mode: 'per-file',
  accepts: PROTECT_INPUT_EXTS,
  optionsSchema: ProtectOptionsSchema,
  defaults: { zipEncryption: 'aes-256' },
  presets: [],
  // A protected copy is the same kind of file as its original.
  outputExt: (inputExt) => inputExt,
  usesSecrets: true,
};
