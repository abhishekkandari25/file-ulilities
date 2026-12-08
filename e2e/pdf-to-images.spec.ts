import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import sharp from 'sharp';
import { launchApp, projectRoot, qpdf } from './launch';

// PDF → To images, driven the way a person would, against the built app in
// out/. Every page here is drawn by the PDFium WebAssembly module inside the
// app's own worker processes, so a run that turns a page into the right pixels
// is also the proof that the packaged .wasm loads.

sharp.cache(false);

let app: ElectronApplication;
let page: Page;
let dir: string;
let first: string;
let second: string;

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const nextStep = () => page.getByTestId('next-step');
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const pagesField = () => page.getByRole('textbox', { name: 'Pages', exact: true });

/** `pages` pages of 200 × 100 pt, each with a red square in its bottom-left corner. */
async function squaresPdf(path: string, pages: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pages; n += 1) {
    doc
      .addPage([200, 100])
      .drawRectangle({ x: 0, y: 0, width: 50, height: 50, color: rgb(1, 0, 0) });
  }
  await writeFile(path, await doc.save());
}

async function pixelAt(path: string, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-pdf-images-'));
  first = join(dir, 'First batch');
  second = join(dir, 'Second batch');
  await mkdir(first);
  await mkdir(second);

  await squaresPdf(join(first, 'a-single.pdf'), 1);
  await squaresPdf(join(first, 'b-three.pdf'), 3);
  await writeFile(join(first, 'c-damaged.pdf'), 'Not a PDF at all.');
  const locked = await qpdf(
    '--encrypt',
    '--user-password=open-me-5T',
    '--owner-password=owner-only',
    '--bits=256',
    '--',
    join(first, 'a-single.pdf'),
    join(first, 'd-locked.pdf'),
  );
  if (locked.code !== 0) throw new Error('could not create d-locked.pdf');

  await squaresPdf(join(second, 'five.pdf'), 5);

  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('turns pages into images: one image, or a folder of them', async () => {
  // The built app is what is under test, not a dev server.
  expect(existsSync(join(projectRoot, 'out', 'main', 'index.js'))).toBe(true);
  await nav('PDF').click();
  await page.getByRole('tab', { name: 'To images' }).click();
  await expect(page.getByText('Drop PDFs or folders here')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'PNG' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: '150 DPI' })).toHaveAttribute('aria-selected', 'true');
  // Quality is a JPEG setting only.
  await expect(page.getByRole('slider', { name: 'Quality' })).toHaveCount(0);

  await page.evaluate((path) => window.api.queue.add('pdf-to-images', [path]), first);
  await mainButton('Convert 4 files').click();

  await expect(page.getByText('Turned the page into an image.')).toBeVisible();
  await expect(page.getByText('Turned 3 pages into images.')).toBeVisible();
  await expect(page.getByText('This file is damaged, or is not really a PDF.')).toBeVisible();
  await expect(pill('Locked')).toHaveCount(1);
  await expect(page.getByText('Has a password. Unlock it first.')).toBeVisible();
  await expect(nextStep()).toContainText('1 file has a password. Remove it with Unlock');
  await page.screenshot({ path: test.info().outputPath('to-images-1-done.png') });

  const output = join(first, 'output');
  expect((await readdir(output)).sort()).toEqual(['a-single.png', 'b-three']);
  expect((await readdir(join(output, 'b-three'))).sort()).toEqual([
    'page-1.png',
    'page-2.png',
    'page-3.png',
  ]);
  const single = await sharp(join(output, 'a-single.png')).metadata();
  expect(single).toMatchObject({ format: 'png', width: 417, height: 208 });
  // The red square is bottom-left; the rest of the page is white.
  expect(await pixelAt(join(output, 'a-single.png'), 20, 190)).toEqual([255, 0, 0]);
  expect(await pixelAt(join(output, 'a-single.png'), 300, 50)).toEqual([255, 255, 255]);
});

test('a page list it cannot read is pointed out where it was typed', async () => {
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.evaluate((path) => window.api.queue.add('pdf-to-images', [path]), second);
  await pagesField().fill('2 to 4');
  await pagesField().press('Enter');
  await expect(page.getByRole('alert')).toHaveText(
    '“2 to 4” is not a page or a range. Type pages like 1-3, 5, 8-last.',
  );
  await expect(mainButton('Convert 1 file')).toBeDisabled();
});

test('JPEG at 300 DPI, only the pages typed; a file without them is tried again', async () => {
  await page.getByRole('tab', { name: 'JPEG' }).click();
  await expect(page.getByRole('slider', { name: 'Quality' })).toHaveValue('85');
  await page.getByRole('tab', { name: '300 DPI' }).click();
  await pagesField().fill('9');
  await pagesField().press('Enter');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await mainButton('Convert 1 file').click();

  await expect(pill('Check pages')).toHaveCount(1);
  await expect(page.getByText('It has only 5 pages.')).toBeVisible();
  await expect(nextStep()).toContainText('1 file was left out');

  await pagesField().fill('2, 4-5');
  await pagesField().press('Enter');
  await expect(nextStep()).toContainText(
    '1 file left out earlier will be tried again with these pages.',
  );
  await mainButton('Convert 1 file').click();
  await expect(page.getByText('Turned 3 of 5 pages into images.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('to-images-2-jpeg.png') });

  const folder = join(second, 'output', 'five');
  expect((await readdir(folder)).sort()).toEqual(['page-2.jpg', 'page-4.jpg', 'page-5.jpg']);
  const image = await sharp(join(folder, 'page-4.jpg')).metadata();
  expect(image).toMatchObject({ format: 'jpeg', width: 833, height: 417, density: 300 });
  const [r, g, b] = await pixelAt(join(folder, 'page-4.jpg'), 40, 380);
  expect(r).toBeGreaterThan(240);
  expect(g).toBeLessThan(20);
  expect(b).toBeLessThan(20);
});
