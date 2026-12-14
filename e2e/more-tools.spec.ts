import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { fixturePdf, WORDS } from '../tests/helpers/ocr';
import { launchApp, projectRoot, qpdf } from './launch';

// Remove metadata, PDF → Page numbers and PDF → To text, driven the way a
// person would, against the built app in out/.

const AUTHOR = 'Jane Q. Example';
/** As a PDF library writes a name into the document information: UTF-16, in hex. */
const AUTHOR_HEX = Buffer.from(AUTHOR, 'utf16le').swap16().toString('hex').toUpperCase();

let app: ElectronApplication;
let page: Page;
let dir: string;

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const nextStep = () => page.getByTestId('next-step');
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });

async function pagesOf(path: string): Promise<number> {
  const { code, stdout } = await qpdf('--show-npages', path);
  if (code !== 0) throw new Error(`qpdf could not read ${path}`);
  return Number(stdout.trim());
}

/** One part of an Office file, as text. */
async function partOf(path: string, name: string): Promise<string> {
  const reader = new ZipReader(new Uint8ArrayReader(await readFile(path)));
  try {
    for (const entry of await reader.getEntries()) {
      if (entry.directory || entry.filename !== name) continue;
      return Buffer.from(await entry.getData(new Uint8ArrayWriter())).toString('utf8');
    }
    throw new Error(`${path} has no part called ${name}`);
  } finally {
    await reader.close();
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-more-tools-'));
  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('Metadata: copies of a PDF and a Word file say nothing about who made them', async () => {
  expect(existsSync(join(projectRoot, 'out', 'main', 'index.js'))).toBe(true);
  const files = join(dir, 'Papers');
  await mkdir(files);
  const doc = await PDFDocument.create();
  doc.addPage([300, 200]);
  doc.setAuthor(AUTHOR);
  doc.setTitle('Quarterly plan');
  await writeFile(join(files, 'plan.pdf'), await doc.save({ useObjectStreams: false }));
  await copyFile(
    join(projectRoot, 'tests', 'fixtures', 'office', 'plain.docx'),
    join(files, 'letter.docx'),
  );
  expect(await partOf(join(files, 'letter.docx'), 'docProps/app.xml')).toContain('LibreOffice');

  await nav('Metadata').click();
  await expect(page.getByRole('heading', { name: 'Remove metadata' })).toBeVisible();
  await expect(page.getByText('Drop PDFs, Office files or folders here')).toBeVisible();
  await expect(page.getByText('Taken out of the copy')).toBeVisible();

  await page.evaluate((path) => window.api.queue.add('metadata', [path]), files);
  await mainButton('Clean 2 files').click();
  await expect(pill('Cleaned')).toHaveCount(2);
  await expect(nextStep()).toContainText('The copies are in the "output" folder');
  await page.screenshot({ path: test.info().outputPath('metadata-done.png') });

  const output = join(files, 'output');
  expect((await readdir(output)).sort()).toEqual(['letter.docx', 'plan.pdf']);
  const pdf = (await readFile(join(output, 'plan.pdf'))).toString('latin1');
  expect(pdf).not.toContain(AUTHOR);
  expect(pdf.toUpperCase()).not.toContain(AUTHOR_HEX);
  expect(pdf).not.toMatch(/\/(Info|Author|Title|Producer|CreationDate)\b/);
  expect(await pagesOf(join(output, 'plan.pdf'))).toBe(1);
  expect(await partOf(join(output, 'letter.docx'), 'docProps/app.xml')).not.toContain(
    'LibreOffice',
  );
  // The text of the letter is the same part, byte for byte.
  expect(await partOf(join(output, 'letter.docx'), 'word/document.xml')).toBe(
    await partOf(join(files, 'letter.docx'), 'word/document.xml'),
  );
  // The originals still say what they said.
  expect((await readFile(join(files, 'plan.pdf'))).toString('latin1')).toContain(AUTHOR_HEX);

  // A cleaned copy has nothing left to remove.
  await page.evaluate(() => window.api.queue.clearAll('metadata'));
  await page.evaluate((path) => window.api.queue.add('metadata', [path]), join(output, 'plan.pdf'));
  await mainButton('Clean 1 file').click();
  await expect(pill('Nothing to remove')).toHaveCount(1);
  await expect(nextStep()).toContainText('had no metadata to remove');
});

test('PDF → Page numbers: the preview follows the options, and a copy is numbered', async () => {
  const files = join(dir, 'Reports');
  await mkdir(files);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    doc.addPage([420, 595]).drawText(`Body ${index + 1}`, { x: 40, y: 300, size: 18, font });
  }
  await writeFile(join(files, 'report.pdf'), await doc.save());

  await nav('PDF').click();
  await page.getByRole('tab', { name: 'Page numbers' }).click();
  await expect(page.getByText('Drop PDFs or folders here')).toBeVisible();
  const preview = page.getByTestId('number-preview');
  const bottom = page.getByRole('textbox', { name: 'Bottom of the page' });
  const top = page.getByRole('textbox', { name: 'Top of the page' });
  await expect(bottom).toHaveValue('Page {page} of {total}');
  await expect(preview).toContainText('Page 1 of 12');

  // An example fills the line last typed in, and sets the digits with it.
  await bottom.focus();
  await page.getByRole('button', { name: 'Bates: DOC000001' }).click();
  await expect(bottom).toHaveValue('DOC{page}');
  await expect(preview).toContainText('DOC000001');
  await page.getByRole('textbox', { name: 'Number of the first page' }).fill('250');
  await page.getByRole('textbox', { name: 'Number of the first page' }).press('Enter');
  await expect(preview).toContainText('DOC000250');

  // Something that cannot be filled in is pointed out, and nothing can start.
  await top.fill('{pages} in all');
  await expect(page.getByTestId('number-options').getByRole('status')).toContainText(
    '{pages} in the header is not something that can be filled in',
  );
  await top.fill('');
  await top.focus();
  await page
    .getByRole('group', { name: 'Fill in' })
    .getByRole('button', { name: '{file}' })
    .click();
  await expect(top).toHaveValue('{file}');
  await expect(preview).toContainText('Report');

  await page.evaluate((path) => window.api.queue.add('pdf-number', [path]), files);
  await mainButton('Number 1 PDF').click();
  await expect(pill('Numbered')).toHaveCount(1);
  await expect(page.getByText('Numbered 3 pages, 000250 to 000252.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('page-numbers-done.png') });

  const copy = join(files, 'output', 'report.pdf');
  expect(await pagesOf(copy)).toBe(3);
  expect((await readFile(copy)).length).toBeGreaterThan(
    (await readFile(join(files, 'report.pdf'))).length,
  );
});

test('PDF → To text: the text of a scan and of a page that already had some', async () => {
  const files = join(dir, 'Scans');
  await mkdir(files);
  await fixturePdf(join(files, 'mixed.pdf'), [
    { kind: 'text', text: 'This line was text all along.' },
    { kind: 'scan' },
  ]);

  await nav('PDF').click();
  await page.getByRole('tab', { name: 'To text' }).click();
  await expect(page.getByText('Drop PDFs, images or folders here')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Chosen languages' })).toContainText('English');

  await page.evaluate((path) => window.api.queue.add('extract-text', [path]), files);
  await mainButton('Save the text of 1 file').click();
  await expect(pill('Text saved')).toHaveCount(1, { timeout: 60_000 });
  await expect(
    page.getByText('Text of all 2 pages; 1 was a scan, read as well as it could be.'),
  ).toBeVisible();

  const text = await readFile(join(files, 'output', 'mixed.txt'), 'utf8');
  expect(text.startsWith('This line was text all along.')).toBe(true);
  for (const word of WORDS) expect(text).toContain(word);
});
