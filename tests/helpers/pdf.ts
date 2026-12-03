import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { binaryResolver } from '../../src/engine/binaries';
import { TEST_BIN_DIR } from './context';

const run = promisify(execFile);

/** The bundled qpdf. Tests that need it cannot run without `npm run fetch:binaries`. */
export function qpdfPath(): string {
  const found = binaryResolver(TEST_BIN_DIR)('qpdf');
  if (!found) {
    throw new Error(
      `qpdf was not found under ${TEST_BIN_DIR}. Run "npm run fetch:binaries" and try again.`,
    );
  }
  return found;
}

/** Runs qpdf and returns its exit code instead of throwing on a non-zero one. */
export async function qpdf(
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run(qpdfPath(), args, { windowsHide: true });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof failed.code !== 'number') throw error;
    return { code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

/** A small, valid, unprotected PDF with one line of text per page. */
export async function makePdf(path: string, pages = 1, text = 'Unlock test'): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) {
    doc.addPage([300, 200]).drawText(`${text} — page ${i + 1}`, { x: 24, y: 100, size: 14, font });
  }
  await writeFile(path, await doc.save());
}

export interface Protection {
  /** Password needed to open the file. Empty = opens for anyone. */
  user: string;
  /** Password that lifts restrictions. */
  owner: string;
  scheme?: 'rc4-40' | 'rc4-128' | 'aes-128' | 'aes-256';
  /** Forbid printing and changes, as "restricted" PDFs do. */
  restrict?: boolean;
}

/**
 * Protects a PDF with qpdf itself. (Test passwords only: unlike the app, this
 * puts them on the command line.)
 */
export async function protectPdf(
  plain: string,
  out: string,
  { user, owner, scheme = 'aes-256', restrict = false }: Protection,
): Promise<void> {
  const bits = scheme === 'rc4-40' ? '40' : scheme === 'aes-256' ? '256' : '128';
  const args = [
    // Old schemes are refused unless explicitly allowed; real files still use them.
    ...(scheme === 'aes-256' ? [] : ['--allow-weak-crypto']),
    '--encrypt',
    `--user-password=${user}`,
    `--owner-password=${owner}`,
    `--bits=${bits}`,
    ...(scheme === 'rc4-128' ? ['--use-aes=n'] : scheme === 'aes-128' ? ['--use-aes=y'] : []),
    ...(restrict && scheme !== 'rc4-40' ? ['--print=none', '--modify=none'] : []),
    ...(restrict && scheme === 'rc4-40' ? ['--print=n', '--modify=n'] : []),
    '--',
    plain,
    out,
  ];
  const result = await qpdf(...args);
  if (result.code !== 0) throw new Error(`could not create fixture ${out}: ${result.stderr}`);
}

export async function isEncrypted(path: string): Promise<boolean> {
  return (await qpdf('--is-encrypted', path)).code === 0;
}

/** Number of pages, read with a library that refuses encrypted files. */
export async function pageCount(path: string): Promise<number> {
  const { readFile } = await import('node:fs/promises');
  return (await PDFDocument.load(await readFile(path))).getPageCount();
}
