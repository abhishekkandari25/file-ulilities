import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { launchApp, projectRoot } from './launch';

// Spreadsheets, driven the way a person would, against the built app in out/.
// The workbooks are made here with the same SheetJS build the app bundles; a
// run that reads them back right is also the proof that the bundled library
// and its code-page tables load in the engine's worker process.

let app: ElectronApplication;
let page: Page;
let dir: string;
let first: string;
let second: string;

const BOM = '﻿';
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const nextStep = () => page.getByTestId('next-step');
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const valuesOnly = () => page.getByTestId('values-only-note');
const guard = () => page.getByRole('checkbox', { name: 'Stop text from running as a formula' });

/** A workbook with one sheet per entry, values as given. */
async function workbook(path: string, sheets: Record<string, unknown[][]>): Promise<void> {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  }
  await writeFile(path, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-sheets-'));
  first = join(dir, 'Reports');
  second = join(dir, 'Lists');
  await mkdir(first);
  await mkdir(second);

  await workbook(join(first, 'a-sales.xlsx'), {
    Q1: [
      ['Region', 'Total'],
      ['North, East', 1250.5],
    ],
    Q2: [
      ['Region', 'Total'],
      ['West', 980],
    ],
    Empty: [],
  });
  await workbook(join(first, 'b-budget.xlsx'), {
    Plan: [
      ['Item', 'Cost'],
      ['Rent', 1200],
      // Excel would run this as a formula, were it written to a CSV as it is.
      ['+ VAT', 240],
    ],
  });
  await writeFile(
    join(first, 'c-contacts.csv'),
    'name;zip\r\n  Ann  ;01234\r\n\r\nBob;2\r\nBob;2\r\n',
  );
  // Made by LibreOffice with a password to open (see tests/fixtures/office).
  await copyFile(
    join(projectRoot, 'tests', 'fixtures', 'office', 'open.xlsx'),
    join(first, 'd-locked.xlsx'),
  );

  await writeFile(join(second, 'list.csv'), 'a,b\r\n1,2\r\n1,2\r\n');

  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('workbooks become CSV: one file, or a folder of one per sheet', async () => {
  expect(existsSync(join(projectRoot, 'out', 'main', 'index.js'))).toBe(true);
  await nav('Spreadsheets').click();
  await expect(page.getByText('Drop spreadsheets or folders here')).toBeVisible();
  await expect(page.getByLabel('Output format')).toHaveValue('csv');
  await expect(valuesOnly()).toHaveCount(0);
  for (const name of ['Trim spaces', 'Drop blank rows', 'Remove duplicate rows']) {
    await expect(page.getByRole('checkbox', { name })).not.toBeChecked();
  }
  await expect(guard()).toBeChecked();

  await page.evaluate((path) => window.api.queue.add('spreadsheets', [path]), first);
  await mainButton('Convert 4 files').click();

  await expect(pill('Converted')).toHaveCount(2);
  await expect(page.getByText('2 sheets.', { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      '1 sheet. Put an apostrophe before 1 cell that began like a formula, so a spreadsheet program shows it instead of running it.',
    ),
  ).toBeVisible();
  await expect(pill('Nothing to do')).toHaveCount(1);
  await expect(
    page.getByText(
      'Already a CSV file with nothing that could run as a formula, and no cleanup is ticked.',
    ),
  ).toBeVisible();
  await expect(pill('Locked')).toHaveCount(1);
  await expect(page.getByText('Has a password. Unlock it first.')).toBeVisible();
  await expect(nextStep()).toHaveText(
    '1 file has a password. Remove it with Unlock (on the left), then convert the unlocked copy.',
  );
  await page.screenshot({ path: test.info().outputPath('spreadsheets-1-csv.png') });

  const output = join(first, 'output');
  expect((await readdir(output)).sort()).toEqual(['a-sales', 'b-budget.csv']);
  // The empty sheet gives no file.
  expect((await readdir(join(output, 'a-sales'))).sort()).toEqual(['Q1.csv', 'Q2.csv']);
  expect(await readFile(join(output, 'a-sales', 'Q1.csv'), 'utf8')).toBe(
    `${BOM}Region,Total\r\n"North, East",1250.5\r\n`,
  );
  expect(await readFile(join(output, 'b-budget.csv'), 'utf8')).toBe(
    `${BOM}Item,Cost\r\nRent,1200\r\n'+ VAT,240\r\n`,
  );
});

test('a CSV becomes a values-only workbook, cleaned up on the way', async () => {
  await page.getByLabel('Output format').selectOption({ label: 'Excel workbook (.xlsx)' });
  // A workbook's text is always text: there is nothing to guard.
  await expect(guard()).toHaveCount(0);
  await expect(valuesOnly()).toHaveText(
    'Values only: formulas give the values they last showed; formatting, charts and macros are not kept.',
  );
  // Nothing to do with the old settings; worth another go with these.
  await page.getByRole('checkbox', { name: 'Trim spaces' }).check();
  await page.getByRole('checkbox', { name: 'Drop blank rows' }).check();
  await page.getByRole('checkbox', { name: 'Remove duplicate rows' }).check();
  await expect(nextStep()).toHaveText(
    '1 file left out earlier will be tried again with these settings.',
  );
  await mainButton('Try 1 file again').click();

  await expect(pill('Converted')).toHaveCount(3);
  await expect(
    page.getByText(
      '3 rows. Kept 1 number-like value as text (leading zeros, or more digits than a number keeps). Trimmed spaces in 1 cell. Removed 1 blank row and 1 duplicate.',
    ),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('spreadsheets-2-xlsx.png') });

  const book = XLSX.read(await readFile(join(first, 'output', 'c-contacts.xlsx')));
  expect(book.SheetNames).toEqual(['c-contacts']);
  const sheet = book.Sheets['c-contacts']!;
  expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([
    ['name', 'zip'],
    ['Ann', '01234'],
    ['Bob', 2],
  ]);
  expect(sheet['B2']).toMatchObject({ t: 's', v: '01234' });
  expect(sheet['B3']).toMatchObject({ t: 'n', v: 2 });
});

test('a CSV saved as CSV with a cleanup ticked is cleaned, not converted', async () => {
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByLabel('Output format').selectOption({ label: 'CSV' });
  await expect(valuesOnly()).toHaveCount(0);
  await page.evaluate((path) => window.api.queue.add('spreadsheets', [path]), second);
  await mainButton('Convert 1 file').click();

  await expect(pill('Cleaned')).toHaveCount(1);
  await expect(
    page.getByText('2 rows. No spaces to trim. Removed 1 duplicate. No blank rows found.'),
  ).toBeVisible();
  expect(await readFile(join(second, 'output', 'list.csv'), 'utf8')).toBe(`${BOM}a,b\r\n1,2\r\n`);
});
