import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from '@cantoo/pdf-lib';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  configure,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import sharp from 'sharp';
import { launchApp, projectRoot, qpdf } from './launch';

// Unlock, Protect, Watermark and the PDF tools, driven the way a person would: add
// files, type a password or pick a level, press the main button, read what the rows say.

sharp.cache(false);
configure({ useWebWorkers: false });

const FIRST = 'open-sesame-7Q';
const SECOND = 'second-key-4Z';
/** The password Protect puts on files. */
const THIRD = 'protect-me-9X';
/** Typed into Protect, but refused for ZIP archives; it must never reach the workers. */
const ACCENTED = 'pässwörd-3K';

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let locked: string;
let pdfs: string;
let merge: string;
let pages: string;
let toProtect: string;
let toWatermark: string;
const originals = new Map<string, string>();

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

async function textPdf(path: string, text: string): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([300, 200]).drawText(text, { x: 24, y: 100, size: 14, font });
  await writeFile(path, await doc.save());
}

const noiseJpeg = (width: number, height: number): Promise<Buffer> =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#777777',
      noise: { type: 'gaussian', mean: 128, sigma: 30 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();

/** Two A4 pages, each a full-page picture at 200 dpi, as a scanner would make. */
async function scannedPdf(path: string): Promise<void> {
  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(await noiseJpeg(1654, 2339));
  for (let i = 0; i < 2; i += 1) {
    doc.addPage([595.28, 841.89]).drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

/** A PDF with a picture and a filled-in signature field (it need not validate). */
async function signedPdf(path: string): Promise<void> {
  const doc = await PDFDocument.create();
  const page1 = doc.addPage([400, 300]);
  page1.drawImage(await doc.embedJpg(await noiseJpeg(1200, 900)), {
    x: 0,
    y: 0,
    width: 400,
    height: 300,
  });
  const { context } = doc;
  const field = context.obj({
    FT: 'Sig',
    T: PDFString.of('Signature1'),
    Type: 'Annot',
    Subtype: 'Widget',
    Rect: [20, 20, 180, 60],
    P: page1.ref,
    V: context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'adbe.pkcs7.detached',
      ByteRange: [0, 100, 200, 300],
      Contents: PDFHexString.of('00'.repeat(64)),
    }),
  });
  const fieldRef = context.register(field);
  page1.node.set(PDFName.of('Annots'), context.obj([fieldRef]));
  doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [fieldRef], SigFlags: 3 }));
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

async function protect(plain: string, out: string, user: string, restrict = false): Promise<void> {
  // Test passwords only: unlike the app, this puts them on the command line.
  const result = await qpdf(
    '--encrypt',
    `--user-password=${user}`,
    '--owner-password=owner-only',
    '--bits=256',
    ...(restrict ? ['--print=none', '--modify=none'] : []),
    '--',
    plain,
    out,
  );
  if (result.code !== 0) throw new Error(`could not protect ${out}`);
}

const isEncrypted = async (path: string): Promise<boolean> =>
  (await qpdf('--is-encrypted', path)).code === 0;

/** A PDF whose page n is `base + n` points wide, so pages can be told apart afterwards. */
async function numberedPdf(path: string, pages: number, base = 200): Promise<void> {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= pages; n += 1) doc.addPage([base + n, 300]);
  await writeFile(path, await doc.save());
}

/** The page numbers of a `numberedPdf` (or a copy of one), in their order in the file. */
async function numbersOf(path: string, base = 200): Promise<number[]> {
  const doc = await PDFDocument.load(await readFile(path));
  return doc.getPages().map((one) => Math.round(one.getWidth()) - base);
}

async function zipOf(text: string, password?: string): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add('notes.txt', new TextReader(text), { password });
  return writer.close();
}

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const nextStep = () => page.getByTestId('next-step');
const summary = () => page.getByTestId('summary');
/** The one main button, at the end of the batch bar (the rail has an "Unlock" too). */
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-docs-'));

  // ── Unlock ──
  locked = join(dir, 'Client files');
  await mkdir(locked);
  const plain = join(dir, 'plain-source.pdf');
  await textPdf(plain, 'Quarterly report');
  await protect(plain, join(locked, 'a-report.pdf'), FIRST);
  await protect(plain, join(locked, 'b-contract.pdf'), SECOND);
  await protect(plain, join(locked, 'c-no-printing.pdf'), '', true);
  await textPdf(join(locked, 'd-open.pdf'), 'Nothing to hide');
  await writeFile(join(locked, 'e-archive.zip'), await zipOf('zipped secret', FIRST));
  await writeFile(
    join(locked, 'f-letter.docx'),
    officeCrypto.encrypt(Buffer.from(await zipOf('stand-in for a Word package')), {
      password: FIRST,
    }),
  );
  for (const name of await readdir(locked)) {
    originals.set(join(locked, name), await sha(join(locked, name)));
  }

  // ── PDF Compress ──
  pdfs = join(dir, 'Pdfs');
  await mkdir(pdfs);
  await scannedPdf(join(pdfs, 'scan.pdf'));
  await signedPdf(join(pdfs, 'signed.pdf'));
  await protect(plain, join(pdfs, 'secret.pdf'), FIRST);
  // Already packed the way the app packs: there is nothing left to gain.
  const packed = await qpdf(
    '--object-streams=generate',
    '--recompress-flate',
    '--compression-level=9',
    plain,
    join(pdfs, 'packed.pdf'),
  );
  if (packed.code !== 0) throw new Error('could not create packed.pdf');

  // ── PDF Merge and Pages ── (page widths tell the pages apart: 1-3, 11-12, 21)
  merge = join(dir, 'Merge');
  await mkdir(merge);
  await numberedPdf(join(merge, 'one.pdf'), 3);
  await numberedPdf(join(merge, 'two.pdf'), 2, 210);
  await numberedPdf(join(merge, 'three.pdf'), 1, 220);
  await protect(plain, join(merge, 'locked.pdf'), FIRST);
  pages = join(dir, 'Pages');
  await mkdir(pages);
  await numberedPdf(join(pages, 'ten.pdf'), 10);
  await numberedPdf(join(pages, 'short.pdf'), 2);

  // ── Protect ──
  toProtect = join(dir, 'To protect');
  await mkdir(toProtect);
  await textPdf(join(toProtect, 'a-report.pdf'), 'Board minutes');
  await copyFile(
    join(projectRoot, 'tests', 'fixtures', 'office', 'plain.docx'),
    join(toProtect, 'b-letter.docx'),
  );
  await writeFile(join(toProtect, 'c-notes.zip'), await zipOf('zipped notes'));
  await protect(plain, join(toProtect, 'd-already.pdf'), FIRST);
  await copyFile(
    join(projectRoot, 'tests', 'fixtures', 'office', 'sheet.xls'),
    join(toProtect, 'e-old.xls'),
  );
  for (const name of await readdir(toProtect)) {
    originals.set(join(toProtect, name), await sha(join(toProtect, name)));
  }

  // ── Watermark ──
  toWatermark = join(dir, 'To watermark');
  await mkdir(toWatermark);
  await textPdf(join(toWatermark, 'a-report.pdf'), 'Board minutes');
  await writeFile(join(toWatermark, 'b-photo.jpg'), await noiseJpeg(900, 600));
  await protect(plain, join(toWatermark, 'c-locked.pdf'), FIRST);
  for (const name of await readdir(toWatermark)) {
    originals.set(join(toWatermark, name), await sha(join(toWatermark, name)));
  }

  ({ app, page, profile } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('Unlock starts with the password box ready', async () => {
  await nav('Unlock').click();
  await expect(page.getByText('Drop locked files or folders here')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await expect(page.getByRole('checkbox', { name: 'Show password' })).toBeChecked();
  await expect(mainButton('Unlock')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('unlock-1-empty.png') });
});

test('a space picked up by a paste is pointed out, not silently changed', async () => {
  const box = page.getByLabel('Password', { exact: true });
  await box.fill(` ${FIRST} `);
  await expect(page.getByText('The password starts or ends with a space.')).toBeVisible();
  await expect(box).toHaveValue(` ${FIRST} `);
  await page.screenshot({ path: test.info().outputPath('unlock-2-space.png') });
  await page.getByRole('button', { name: 'Remove the space' }).click();
  await expect(box).toHaveValue(FIRST);
  await expect(page.getByText(/starts or ends with a space/)).toHaveCount(0);

  // Hidden on request, and still the same text.
  await page.getByRole('checkbox', { name: 'Show password' }).uncheck();
  await expect(box).toHaveAttribute('type', 'password');
  await page.getByRole('checkbox', { name: 'Show password' }).check();
  await expect(box).toHaveAttribute('type', 'text');
  await box.fill('');
});

test('without a password, files that need one say so and the rest are done', async () => {
  const added = await page.evaluate((path) => window.api.queue.add('unlock', [path]), locked);
  expect(added).toMatchObject({ added: 6, unsupported: 0 });
  await expect(mainButton('Unlock 6 files')).toBeEnabled();
  await expect(nextStep()).toHaveText('No password typed yet. Files that need one will say so.');
  // No size-change columns here: an unlocked copy is not about size.
  await expect(page.getByRole('columnheader', { name: 'Change' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('unlock-3-queued.png') });

  await mainButton('Unlock 6 files').click();
  await expect(pill('Needs password')).toHaveCount(4);
  // Restricted but opens for anyone: no password was ever needed.
  await expect(pill('Unlocked')).toHaveCount(1);
  await expect(pill('Not locked')).toHaveCount(1);
  await expect(nextStep()).toHaveText('4 files need a password. Type it above, then press Enter.');
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('unlock-4-needs-password.png') });
});

test('typing the password and pressing Enter tries the locked files again', async () => {
  await page.keyboard.type(FIRST);
  await expect(mainButton('Try 4 files again')).toBeEnabled();
  await page.keyboard.press('Enter');

  await expect(pill('Unlocked')).toHaveCount(4);
  await expect(pill('Wrong password')).toHaveCount(1);
  await expect(summary()).toHaveText('6 files · 4 unlocked · 1 not locked · 1 wrong password');
  await expect(nextStep()).toHaveText(
    'That password did not open 1 file. Type another above, then press Enter.',
  );
  // It was right for some files, so a second box is offered, already focused.
  await expect(page.getByRole('textbox', { name: 'Password 2' })).toBeFocused();
  // Nothing new to try yet: the button waits.
  await expect(mainButton('Unlock')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('unlock-5-one-left.png') });
});

test('a second password finishes the job; originals keep their passwords', async () => {
  await page.keyboard.type(SECOND);
  await expect(mainButton('Try 1 file again')).toBeEnabled();
  await page.keyboard.press('Enter');

  await expect(pill('Unlocked')).toHaveCount(5);
  await expect(pill('Wrong password')).toHaveCount(0);
  await expect(nextStep()).toHaveText(
    'The copies are in the "output" folder next to the originals. The originals are unchanged.',
  );
  await page.screenshot({ path: test.info().outputPath('unlock-6-done.png') });

  const out = join(locked, 'output');
  for (const name of ['a-report.pdf', 'b-contract.pdf', 'c-no-printing.pdf']) {
    expect(await isEncrypted(join(out, name)), name).toBe(false);
    expect((await PDFDocument.load(await readFile(join(out, name)))).getPageCount()).toBe(1);
  }
  // The archive opens with no password now, with its content intact.
  const reader = new ZipReader(
    new Uint8ArrayReader(new Uint8Array(await readFile(join(out, 'e-archive.zip')))),
  );
  const [entry] = await reader.getEntries();
  if (!entry || entry.directory) throw new Error('the archive should hold one file');
  expect(entry.encrypted).toBe(false);
  expect(await entry.getData(new TextWriter())).toBe('zipped secret');
  await reader.close();
  expect(officeCrypto.isEncrypted(await readFile(join(out, 'f-letter.docx')))).toBe(false);
  // A file that was never locked is not copied unless asked for.
  expect(existsSync(join(out, 'd-open.pdf'))).toBe(false);
  expect((await readdir(out)).filter((name) => name.endsWith('.partial'))).toEqual([]);

  for (const [path, hash] of originals) expect(await sha(path), path).toBe(hash);
  expect(await isEncrypted(join(locked, 'a-report.pdf'))).toBe(true);
});

test('files that are not locked are copied only when asked', async () => {
  const copyToo = page.getByRole('checkbox', { name: /Also copy files that are not locked/ });
  await copyToo.check();
  await mainButton('Try 1 file again').click();
  await expect(pill('Copied')).toHaveCount(1);
  expect(await sha(join(locked, 'output', 'd-open.pdf'))).toBe(
    originals.get(join(locked, 'd-open.pdf')),
  );
  await copyToo.uncheck();
});

test('a protected sheet is unlocked without any password', async () => {
  // A workbook written by LibreOffice with its sheet protected. It opens for
  // anyone; the lock only stops editing.
  const book = join(dir, 'Budget', 'budget.xlsx');
  await mkdir(join(dir, 'Budget'));
  await copyFile(join(projectRoot, 'tests', 'fixtures', 'office', 'sheet.xlsx'), book);
  const before = await sha(book);

  await page.evaluate((path) => window.api.queue.add('unlock', [path]), book);
  await mainButton('Unlock 1 file').click();
  await expect(page.getByText('Needed no password. Edit protection removed.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('unlock-7-edit-protection.png') });

  const reader = new ZipReader(
    new Uint8ArrayReader(
      new Uint8Array(await readFile(join(dir, 'Budget', 'output', 'budget.xlsx'))),
    ),
  );
  let sheets = 0;
  for (const entry of await reader.getEntries()) {
    if (entry.directory || !entry.filename.startsWith('xl/worksheets/')) continue;
    sheets += 1;
    expect(await entry.getData(new TextWriter())).not.toContain('sheetProtection');
  }
  await reader.close();
  expect(sheets).toBeGreaterThan(0);
  expect(await sha(book)).toBe(before);
});

test('PDF Compress: three levels, and each file says what happened to it', async () => {
  await nav('PDF').click();
  // Compress is the tab the PDF page opens on.
  await expect(page.getByRole('tab', { name: 'Compress' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByText('Drop PDFs or folders here')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Medium/ })).toBeChecked();
  await page.screenshot({ path: test.info().outputPath('pdf-1-empty.png') });

  await page.evaluate((path) => window.api.queue.add('pdf-compress', [path]), pdfs);
  await mainButton('Compress 4 files').click();

  await expect(pill('Compressed')).toHaveCount(1);
  await expect(pill('Not smaller')).toHaveCount(1);
  await expect(pill('Locked')).toHaveCount(1);
  await expect(pill('Signed')).toHaveCount(1);
  await expect(summary()).toContainText('4 files · 1 compressed · 1 not smaller');
  await expect(nextStep()).toContainText('1 file has a password. Remove it with Unlock');
  await page.screenshot({ path: test.info().outputPath('pdf-2-medium.png') });

  const before = await stat(join(pdfs, 'scan.pdf'));
  const after = await stat(join(pdfs, 'output', 'scan.pdf'));
  expect(after.size).toBeLessThan(before.size * 0.8);
  const copy = await PDFDocument.load(await readFile(join(pdfs, 'output', 'scan.pdf')));
  expect(copy.getPageCount()).toBe(2);
  // Nothing was written for the three that were left out.
  expect((await readdir(join(pdfs, 'output'))).sort()).toEqual(['scan.pdf']);
});

test('PDF Compress: a signed file is compressed only after saying so', async () => {
  const include = page.getByRole('checkbox', { name: /Include signed PDFs/ });
  await expect(include).not.toBeChecked();
  await include.check();
  await mainButton('Compress 1 file').click();
  await expect(pill('Compressed')).toHaveCount(2);
  await expect(page.getByText('The signature is not valid in this copy.')).toBeVisible();
  expect(existsSync(join(pdfs, 'output', 'signed.pdf'))).toBe(true);
  await include.uncheck();
});

test('PDF Compress: a stronger level retries what did not shrink', async () => {
  await expect(mainButton('Compress')).toBeDisabled();
  await page.getByText('Aggressive', { exact: true }).click();
  await expect(page.getByRole('radio', { name: /Aggressive/ })).toBeChecked();
  await mainButton('Compress 1 file').click();
  await expect(page.getByText('Could not be made smaller. No copy saved.')).toBeVisible();
  await expect(nextStep()).toContainText('1 file has a password');
  await page.screenshot({ path: test.info().outputPath('pdf-3-aggressive.png') });
  expect(existsSync(join(pdfs, 'output', 'packed.pdf'))).toBe(false);
  await page.getByText('Medium', { exact: true }).click();
});

test('PDF Merge: the PDFs in the list become one, in its order', async () => {
  await page.getByRole('tab', { name: 'Merge' }).click();
  await expect(page.getByText('Drop PDFs or folders here')).toBeVisible();

  // One file is not enough, and the bar says what is missing.
  await page.evaluate((path) => window.api.queue.add('pdf-merge', [path]), join(merge, 'one.pdf'));
  await expect(mainButton('Merge')).toBeDisabled();
  await expect(page.locator('footer')).toContainText('Add at least one more PDF to merge.');

  await page.evaluate(
    (paths) => window.api.queue.add('pdf-merge', paths),
    [join(merge, 'three.pdf'), join(merge, 'two.pdf')],
  );
  await expect(page.getByRole('columnheader', { name: 'Order' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('pdf-4-merge-queued.png') });
  await mainButton('Merge 3 PDFs').click();

  await expect(pill('Merged')).toHaveCount(3);
  await expect(page.locator('footer')).toContainText('merged.pdf');
  await page.screenshot({ path: test.info().outputPath('pdf-5-merged.png') });
  expect(await numbersOf(join(merge, 'output', 'merged.pdf'))).toEqual([1, 2, 3, 21, 11, 12]);
});

test('PDF Merge: a PDF with a password is named, and left out only once that is said', async () => {
  await page.evaluate(
    (path) => window.api.queue.add('pdf-merge', [path]),
    join(merge, 'locked.pdf'),
  );
  await mainButton('Merge 4 PDFs').click();

  // Nothing is written; the locked row says why and the others wait again.
  await expect(pill('Locked')).toHaveCount(1);
  await expect(page.locator('footer')).toContainText('Has a password. Unlock it first.');
  await expect(mainButton('Merge 3 PDFs')).toBeEnabled();
  expect((await readdir(join(merge, 'output'))).sort()).toEqual(['merged.pdf']);
  await page.screenshot({ path: test.info().outputPath('pdf-6-merge-locked.png') });

  await mainButton('Merge 3 PDFs').click();
  await expect(pill('Merged')).toHaveCount(3);
  await expect(nextStep()).toContainText('1 PDF has a password and will be left out.');
  // The earlier result is kept; the new one is numbered beside it.
  expect(await numbersOf(join(merge, 'output', 'merged (1).pdf'))).toEqual([1, 2, 3, 21, 11, 12]);
});

test('PDF Pages: a page list it cannot read is pointed out where it was typed', async () => {
  await page.getByRole('tab', { name: 'Pages' }).click();
  await page.evaluate(
    (paths) => window.api.queue.add('pdf-pages', paths),
    [join(pages, 'ten.pdf'), join(pages, 'short.pdf')],
  );
  await page.getByRole('tab', { name: 'Remove' }).click();
  await expect(mainButton('Remove pages in 2 files')).toBeDisabled();

  const field = page.getByRole('textbox', { name: 'Pages', exact: true });
  await field.fill('9 to 10');
  await field.press('Enter');
  await expect(page.getByRole('alert')).toHaveText(
    '“9 to 10” is not a page or a range. Type pages like 1-3, 5, 8-last.',
  );
  // What was typed stays, to be corrected rather than typed again.
  await expect(field).toHaveValue('9 to 10');
  await expect(mainButton('Remove pages in 2 files')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('pdf-7-pages-typo.png') });
});

test('PDF Pages: removes pages, and leaves alone a file it has nothing to do with', async () => {
  const field = page.getByRole('textbox', { name: 'Pages', exact: true });
  await field.fill('9-10');
  await field.press('Enter');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await mainButton('Remove pages in 2 files').click();

  await expect(page.getByText('Removed 2 of 10 pages.')).toBeVisible();
  await expect(pill('Check pages')).toHaveCount(1);
  await expect(page.getByText('It has only 2 pages.')).toBeVisible();
  await expect(nextStep()).toContainText('1 file was left as it was');
  await page.screenshot({ path: test.info().outputPath('pdf-8-pages-removed.png') });
  expect(await numbersOf(join(pages, 'output', 'ten.pdf'))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(existsSync(join(pages, 'output', 'short.pdf'))).toBe(false);
});

test('PDF Pages: new settings try the left-out file again; a split makes a folder', async () => {
  await page.getByRole('tab', { name: 'Split' }).click();
  // Every page on its own needs no page list.
  await expect(page.getByRole('textbox', { name: 'Pages', exact: true })).toHaveCount(0);
  await expect(nextStep()).toContainText(
    '1 file left out earlier will be tried again with these settings.',
  );
  await mainButton('Split 1 file').click();

  await expect(page.getByText('Split into 2 files.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('pdf-9-pages-split.png') });
  const folder = join(pages, 'output', 'short');
  expect((await readdir(folder)).sort()).toEqual(['short-1.pdf', 'short-2.pdf']);
  expect(await numbersOf(join(folder, 'short-2.pdf'))).toEqual([2]);
  await page.getByRole('tab', { name: 'Keep' }).click();
});

/** Reads the one file in a ZIP archive with a password: its text, and how it was encrypted. */
async function readZipped(
  path: string,
  password: string,
): Promise<{ text: string; encrypted: boolean; zipCrypto: boolean }> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(path))));
  try {
    const [entry] = await reader.getEntries();
    if (!entry || entry.directory) throw new Error(`${path} holds no file`);
    return {
      text: await entry.getData(new TextWriter(), { password }),
      encrypted: entry.encrypted,
      zipCrypto: entry.zipCrypto,
    };
  } finally {
    await reader.close();
  }
}

test('Protect starts with the password box ready, and hidden', async () => {
  await nav('Protect').click();
  await expect(page.getByText('Drop files or folders to protect here')).toBeVisible();
  const box = page.getByLabel('Password', { exact: true });
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('type', 'password');
  await expect(page.getByRole('checkbox', { name: 'Show password' })).not.toBeChecked();
  await expect(mainButton('Protect')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('protect-1-empty.png') });
});

test('Protect: the password is typed twice, and a slip is caught before anything starts', async () => {
  const added = await page.evaluate((path) => window.api.queue.add('protect', [path]), toProtect);
  expect(added).toMatchObject({ added: 5, unsupported: 0 });
  await expect(mainButton('Protect 5 files')).toBeDisabled();
  await expect(page.locator('footer')).toContainText('Type a password above.');

  // Enter in the first box moves on to the second.
  await page.keyboard.type(THIRD);
  await page.keyboard.press('Enter');
  const again = page.getByLabel('Type it again');
  await expect(again).toBeFocused();
  await expect(page.locator('footer')).toContainText(
    'Type the password again, to be sure it is the one you meant.',
  );

  await page.keyboard.type('protect-me-9Y');
  await expect(again).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('footer')).toContainText('The two passwords are not the same.');
  await expect(mainButton('Protect 5 files')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('protect-2-mismatch.png') });

  await again.fill(THIRD);
  await expect(page.getByText('The passwords match.')).toBeVisible();
  await expect(mainButton('Protect 5 files')).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('protect-3-ready.png') });
});

test('Protect: each copy opens with the password, and only with it', async () => {
  await page.getByLabel('Type it again').press('Enter');

  await expect(pill('Protected')).toHaveCount(3);
  await expect(pill('Has a password')).toHaveCount(1);
  await expect(pill('Not supported')).toHaveCount(1);
  await expect(page.getByText(/Save it as \.docx, \.xlsx or \.pptx first\./)).toBeVisible();
  await expect(nextStep()).toHaveText('1 file could not be given a password. Its row says why.');
  await page.screenshot({ path: test.info().outputPath('protect-4-done.png') });

  const out = join(toProtect, 'output');
  expect((await readdir(out)).sort()).toEqual(['a-report.pdf', 'b-letter.docx', 'c-notes.zip']);

  const pdf = join(out, 'a-report.pdf');
  expect((await qpdf('--requires-password', pdf)).code).toBe(0);
  expect((await qpdf('--requires-password', `--password=${THIRD}`, pdf)).code).toBe(3);
  expect((await qpdf('--requires-password', `--password=${FIRST}`, pdf)).code).toBe(0);

  const docx = await readFile(join(out, 'b-letter.docx'));
  expect(officeCrypto.isEncrypted(docx)).toBe(true);
  expect(Buffer.from(await officeCrypto.decrypt(docx, { password: THIRD }))).toEqual(
    await readFile(join(toProtect, 'b-letter.docx')),
  );

  const zip = join(out, 'c-notes.zip');
  expect(await readZipped(zip, THIRD)).toEqual({
    text: 'zipped notes',
    encrypted: true,
    zipCrypto: false,
  });
  await expect(readZipped(zip, FIRST)).rejects.toThrow();

  for (const [path, hash] of originals) {
    if (path.startsWith(toProtect)) expect(await sha(path), path).toBe(hash);
  }
});

test('Protect: a ZIP archive takes only a plain-letter password; the weak scheme on request', async () => {
  const more = join(toProtect, 'f-more.zip');
  await writeFile(more, await zipOf('more notes'));
  await page.evaluate((path) => window.api.queue.add('protect', [path]), more);
  await expect(mainButton('Protect 1 file')).toBeEnabled();

  await page.getByLabel('Password', { exact: true }).fill(ACCENTED);
  await page.getByLabel('Type it again').fill(ACCENTED);
  await expect(page.locator('footer')).toContainText(
    'ZIP archives need a password of English letters, digits and symbols.',
  );
  // Why, and what to do about it, is said where the password is typed.
  await expect(page.getByRole('status').filter({ hasText: 'other programs read' })).toContainText(
    'Use another password, or remove the ZIP archives from the list.',
  );
  await expect(mainButton('Protect 1 file')).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('protect-5-zip-letters.png') });

  await page.getByLabel('Password', { exact: true }).fill(THIRD);
  await page.getByLabel('Type it again').fill(THIRD);
  await page.getByLabel('ZIP encryption').selectOption('zipcrypto');
  await expect(page.getByText(/Opens in nearly every unzip program/)).toBeVisible();
  // Saved a moment after the change, as every setting is.
  await expect
    .poll(() => readFile(join(profile, 'settings.json'), 'utf8'))
    .toContain('"zipEncryption": "zipcrypto"');
  await mainButton('Protect 1 file').click();

  await expect(pill('Protected')).toHaveCount(4);
  expect(await readZipped(join(toProtect, 'output', 'f-more.zip'), THIRD)).toEqual({
    text: 'more notes',
    encrypted: true,
    zipCrypto: true,
  });
});

test('Watermark: the text is checked as it is typed, and the preview follows it', async () => {
  await nav('Watermark').click();
  await expect(page.getByText('Drop PDFs, pictures or folders here')).toBeVisible();
  const added = await page.evaluate(
    (path) => window.api.queue.add('watermark', [path]),
    toWatermark,
  );
  expect(added).toMatchObject({ added: 3, unsupported: 0 });
  await expect(mainButton('Watermark 3 files')).toBeDisabled();
  await expect(page.locator('footer')).toContainText('Type the text of the watermark.');

  const box = page.getByLabel('Watermark text');
  await box.fill('机密');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'cannot show' })).toContainText(
    'The watermark cannot show 机 密.',
  );
  await expect(mainButton('Watermark 3 files')).toBeDisabled();
  await expect(page.getByRole('img', { name: 'On a page' })).toHaveCount(0);

  await box.fill('CONFIDENTIAL — Ελλάδα');
  const preview = page.getByRole('img', { name: 'On a page' });
  await expect(preview).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await expect(page.getByRole('img', { name: 'On a photo' })).toBeVisible();
  // The preview changes with the options.
  const diagonal = await preview.getAttribute('src');
  await page.getByLabel('Position').selectOption('repeated');
  await expect(preview).not.toHaveAttribute('src', diagonal ?? '');
  await expect(mainButton('Watermark 3 files')).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('watermark-1-ready.png') });
});

test('Watermark: PDFs and pictures get it; a locked PDF is pointed to Unlock', async () => {
  await mainButton('Watermark 3 files').click();

  await expect(pill('Watermarked')).toHaveCount(2);
  await expect(pill('Locked')).toHaveCount(1);
  await expect(nextStep()).toHaveText(
    '1 PDF has a password. Remove it with Unlock (on the left), then watermark the unlocked copy.',
  );
  await page.screenshot({ path: test.info().outputPath('watermark-2-done.png') });

  const out = join(toWatermark, 'output');
  expect((await readdir(out)).sort()).toEqual(['a-report.pdf', 'b-photo.jpg']);

  // Repeated: the text is drawn many times over the page, as shapes.
  const pdf = join(out, 'a-report.pdf');
  const qdf = join(dir, 'watermarked-qdf.pdf');
  expect((await qpdf('--qdf', '--object-streams=disable', pdf, qdf)).code).toBe(0);
  const content = (await readFile(qdf)).toString('latin1');
  expect(content.match(/\/Wm Do/g)?.length ?? 0).toBeGreaterThan(5);
  expect((await PDFDocument.load(await readFile(pdf))).getPageCount()).toBe(1);

  const photo = await sharp(join(out, 'b-photo.jpg')).metadata();
  expect(photo).toMatchObject({ format: 'jpeg', width: 900, height: 600 });

  for (const [path, hash] of originals) {
    if (path.startsWith(toWatermark)) expect(await sha(path), path).toBe(hash);
  }
});

test('passwords were never written to disk', async () => {
  // Close first, so that everything the app means to save has been saved.
  await app.close();
  const needles = [FIRST, SECOND, THIRD, ACCENTED].flatMap((password) => [
    Buffer.from(password, 'utf8'),
    Buffer.from(password, 'utf16le'),
  ]);
  const hits: string[] = [];
  let scanned = 0;
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const bytes = await readFile(path);
      scanned += 1;
      if (needles.some((needle) => bytes.includes(needle))) hits.push(path);
    }
  };
  await walk(profile);
  expect(scanned).toBeGreaterThan(0);
  expect(hits).toEqual([]);
  const settings = await readFile(join(profile, 'settings.json'), 'utf8');
  expect(settings).toContain('copyUnprotected');
  // The ZIP choice is a setting and is kept; the password beside it is not.
  expect(settings).toContain('zipcrypto');
});
