import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from '@cantoo/pdf-lib';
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

/**
 * A PDF whose page n is `base + n` points wide, so that which page ended up
 * where can be read back from the widths.
 */
export async function numberedPdf(path: string, pages: number, base = 200): Promise<void> {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= pages; n += 1) doc.addPage([base + n, 300]);
  await writeFile(path, await doc.save());
}

/** The page numbers of a `numberedPdf` (or a copy of one), in their order in the file. */
export async function numbersOf(path: string, base = 200): Promise<number[]> {
  const { readFile } = await import('node:fs/promises');
  const doc = await PDFDocument.load(await readFile(path));
  return doc.getPages().map((page) => Math.round(page.getWidth()) - base);
}

/** How far each page is turned, in degrees. */
export async function turnsOf(path: string): Promise<number[]> {
  const { readFile } = await import('node:fs/promises');
  const doc = await PDFDocument.load(await readFile(path));
  return doc.getPages().map((page) => page.getRotation().angle);
}

/** A PDF whose form holds a filled-in signature field (it need not validate). */
export async function signedPdf(path: string, signed: boolean): Promise<void> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const { context } = doc;
  const field = context.obj({
    FT: 'Sig',
    T: PDFString.of('Signature1'),
    Type: 'Annot',
    Subtype: 'Widget',
    Rect: [20, 20, 180, 60],
    P: page.ref,
  });
  if (signed) {
    field.set(
      PDFName.of('V'),
      context.obj({
        Type: 'Sig',
        Filter: 'Adobe.PPKLite',
        SubFilter: 'adbe.pkcs7.detached',
        ByteRange: [0, 100, 200, 300],
        Contents: PDFHexString.of('00'.repeat(64)),
      }),
    );
  }
  const fieldRef = context.register(field);
  page.node.set(PDFName.of('Annots'), context.obj([fieldRef]));
  doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [fieldRef], SigFlags: 3 }));
  await writeFile(path, await doc.save({ useObjectStreams: false }));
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
