import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import sharp from 'sharp';
import { openPdf } from '../src/engine/lib/pdfium';
import { fixturePdf, scannedImage, WORDS } from '../tests/helpers/ocr';
import { launchApp, projectRoot, qpdf } from './launch';

// PDF → Make searchable, driven the way a person would, against the built app
// in out/. English ships with the app, so the first test needs no add-on; the
// second imports German and the page-orientation data on the Add-Ons page when
// `node scripts/build-addon-mirror.mjs --addon=tessdata --files=deu,osd` has
// prepared them in release-addons/.

sharp.cache(false);

let app: ElectronApplication;
let page: Page;
let dir: string;
let files: string;

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const nextStep = () => page.getByTestId('next-step');
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const chosen = () => page.getByRole('list', { name: 'Chosen languages' });
const addLanguage = () => page.getByRole('combobox', { name: 'Add a language' });

/** A data file prepared in release-addons/, or null. */
function mirrored(code: string): string | null {
  const root = join(projectRoot, 'release-addons');
  if (!existsSync(root)) return null;
  for (const release of readdirSync(root)) {
    const file = join(root, release, `${code}.traineddata`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** Where `word` is in the text a PDF viewer would search, page by page. */
async function found(path: string, word: string): Promise<number[]> {
  const opened = await openPdf(path, { maxBytes: 1e9 });
  if (opened.kind !== 'ok') throw new Error(`${path} did not open: ${opened.kind}`);
  try {
    const pages: number[] = [];
    for (let index = 0; index < opened.doc.pageCount; index += 1) {
      if ((opened.doc.findText(index, word) ?? []).length > 0) pages.push(index);
    }
    return pages;
  } finally {
    opened.doc.close();
  }
}

const networkLog = () =>
  app.evaluate(
    () =>
      (globalThis as unknown as { __FILE_UTILS_NETLOG__: { blocked: string[]; allowed: string[] } })
        .__FILE_UTILS_NETLOG__,
  );

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-pdf-ocr-'));
  files = join(dir, 'Scans');
  await mkdir(files);
  // A scanned page followed by one that already has text.
  await fixturePdf(join(files, 'a-scan.pdf'), [{ kind: 'scan' }, { kind: 'text' }]);
  // A photo of a page, as a JPEG with no text.
  const photo = await scannedImage(432, 288, ['DOLPHIN', 'MOUNTAIN', 'BICYCLE', 'GARDEN']);
  await writeFile(
    join(files, 'b-photo.jpg'),
    await sharp(photo.png).jpeg({ quality: 90 }).withMetadata({ density: 300 }).toBuffer(),
  );
  const locked = await qpdf(
    '--encrypt',
    '--user-password=open-me-5T',
    '--owner-password=owner-only',
    '--bits=256',
    '--',
    join(files, 'a-scan.pdf'),
    join(files, 'c-locked.pdf'),
  );
  if (locked.code !== 0) throw new Error('could not create c-locked.pdf');

  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('reads English out of the box: a PDF and an image become searchable', async () => {
  expect(existsSync(join(projectRoot, 'out', 'main', 'index.js'))).toBe(true);
  const before = await networkLog();

  await nav('PDF').click();
  await page.getByRole('tab', { name: 'Make searchable' }).click();
  await expect(page.getByText('Drop PDFs, images or folders here')).toBeVisible();
  await expect(chosen().getByRole('listitem')).toHaveText(['English']);
  await expect(addLanguage()).toBeDisabled();
  await expect(addLanguage()).toHaveValue('');
  await expect(page.getByTestId('ocr-addons-note')).toContainText(
    'Add languages on the Add-Ons page.',
  );
  await expect(page.getByTestId('ocr-addons-note')).toContainText('Page orientation');

  await page.evaluate((path) => window.api.queue.add('pdf-ocr', [path]), files);
  await mainButton('Make 3 files searchable').click();

  await expect(page.getByText('Added text to 1 of 2 pages; 1 already had text.')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('Added text to the image.')).toBeVisible({ timeout: 60_000 });
  await expect(pill('Searchable')).toHaveCount(2);
  await expect(pill('Locked')).toHaveCount(1);
  await expect(page.getByText('Has a password. Unlock it first.')).toBeVisible();
  await expect(nextStep()).toContainText('1 file has a password. Remove it with Unlock');
  await page.screenshot({ path: test.info().outputPath('make-searchable-1-done.png') });

  const output = join(files, 'output');
  expect((await readdir(output)).sort()).toEqual(['a-scan.pdf', 'b-photo.pdf']);
  for (const word of WORDS) expect(await found(join(output, 'a-scan.pdf'), word)).toEqual([0]);
  for (const word of ['DOLPHIN', 'MOUNTAIN', 'BICYCLE', 'GARDEN']) {
    expect(await found(join(output, 'b-photo.pdf'), word)).toEqual([0]);
  }

  // Reading went nowhere near the network.
  const after = await networkLog();
  expect(after.blocked).toEqual(before.blocked);
  expect(after.allowed).toEqual(before.allowed);
});

const GERMAN = mirrored('deu');
const ORIENTATION = mirrored('osd');

test('an imported language can be chosen, and one removed later is pointed out', async () => {
  test.skip(
    !GERMAN || !ORIENTATION,
    'needs release-addons: node scripts/build-addon-mirror.mjs --addon=tessdata --files=deu,osd',
  );
  await page.getByRole('button', { name: 'Open Add-Ons' }).click();
  const languages = page.getByTestId('addon-tessdata');
  await expect(languages).toBeVisible();
  await expect(languages.getByRole('list', { name: 'Installed languages' })).toContainText(
    'Comes with the app.',
  );
  await expect(page.getByTestId('addon-osd').getByTestId('addon-status')).toHaveText(
    'Not installed',
  );

  // Both files in one pick, as someone offline would bring them.
  await app.evaluate(
    ({ dialog }, chosenFiles) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosenFiles });
    },
    [GERMAN!, ORIENTATION!],
  );
  await languages.getByRole('button', { name: 'Import from a file…' }).click();
  await expect(languages.getByTestId('data-import-outcome')).toHaveText(
    'Installed German and Page orientation.',
  );
  await expect(languages.getByTestId('data-item-deu')).toContainText(
    'Imported from a file; it matched its fingerprint.',
  );
  await expect(page.getByTestId('addon-osd').getByTestId('addon-status')).toHaveText('Installed');
  await page.screenshot({ path: test.info().outputPath('make-searchable-2-addons.png') });

  await nav('PDF').click();
  await page.getByRole('tab', { name: 'Make searchable' }).click();
  await expect(addLanguage()).toBeEnabled();
  await addLanguage().selectOption({ label: 'German' });
  await expect(chosen().getByRole('listitem')).toHaveCount(2);
  await expect(chosen().getByRole('listitem').first()).toContainText('English');
  await expect(chosen().getByRole('listitem').first()).toContainText('main');
  await page.getByRole('button', { name: 'Make German the main language' }).click();
  await expect(chosen().getByRole('listitem').first()).toContainText('German');
  await expect(chosen().getByRole('listitem').first()).toContainText('main');
  await expect(chosen().getByRole('listitem').last()).toHaveText('English');
  await expect(page.getByText('Pages that are sideways or upside down are turned')).toBeVisible();
  await expect(page.getByTestId('ocr-addons-note')).not.toContainText('Page orientation');
  // Remembered for next time.
  await expect
    .poll(() => page.evaluate(async () => (await window.api.settings.get()).toolOptions['pdf-ocr']))
    .toEqual({ languages: ['deu', 'eng'] });
  await page.screenshot({ path: test.info().outputPath('make-searchable-3-german.png') });

  // German is removed on the Add-Ons page while still chosen here.
  await nav('Add-Ons').click();
  await languages.getByRole('button', { name: 'Remove German' }).click();
  await expect(languages.getByTestId('data-item-deu')).toContainText('Download');
  await nav('PDF').click();
  await page.getByRole('tab', { name: 'Make searchable' }).click();
  await expect(page.getByTestId('ocr-language-deu')).toContainText('not installed');
  const missing =
    'German is no longer installed. Add it again on the Add-Ons page, or remove it here.';
  await expect(page.getByTestId('ocr-addons-note')).toContainText(missing);

  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.evaluate((path) => window.api.queue.add('pdf-ocr', [path]), files);
  await expect(mainButton('Make 3 files searchable')).toBeDisabled();
  await expect(page.locator('footer').getByText(missing)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('make-searchable-4-missing.png') });

  await page.getByRole('button', { name: 'Remove German' }).click();
  await expect(chosen().getByRole('listitem')).toHaveText(['English']);
  await expect(mainButton('Make 3 files searchable')).toBeEnabled();
});
