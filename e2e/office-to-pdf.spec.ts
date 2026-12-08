import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { libreOfficeDirs, resolveLibreOffice } from '../src/main/addons/libreoffice';
import { launchApp, projectRoot, qpdf } from './launch';

// PDF → Office → PDF through the real window: what it says without
// LibreOffice, the Add-Ons card that only takes the user's own copy, and
// Word and PowerPoint files made into PDFs by the LibreOffice installed on
// this computer. LibreOffice is never downloaded, so without one installed
// where its installers put it the tests that need it are skipped.

const run = promisify(execFile);
const MIN_VERSION = '26.8.3';

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let folder: string;
let report: string;
let deck: string;

/** The launcher a user would choose, and the program the app runs for it. */
const soffice = ((): { launcher: string; program: string } | null => {
  for (const programDir of libreOfficeDirs(process.platform)) {
    const launcher = join(programDir, process.platform === 'win32' ? 'soffice.exe' : 'soffice');
    if (!existsSync(launcher)) continue;
    const resolved = resolveLibreOffice(launcher, process.platform);
    if ('path' in resolved) return { launcher, program: resolved.path };
  }
  return null;
})();
const NO_SOFFICE = 'LibreOffice is not installed where its installers put it';

const isOlder = (a: string, b: string): boolean => {
  const [left, right] = [a, b].map((v) => v.split('.').map((part) => Number(part) || 0));
  for (let i = 0; i < Math.max(left!.length, right!.length); i += 1) {
    const difference = (left![i] ?? 0) - (right![i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
};

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const notice = () => page.getByTestId('office-addon-notice');
const card = () => page.getByTestId('addon-libreoffice');

async function openTab(): Promise<void> {
  await nav('PDF').click();
  await page.getByRole('tab', { name: 'Office → PDF' }).click();
  await expect(page.getByText('Drop documents, presentations or folders here')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-office-'));
  folder = join(dir, 'Board papers 2026');
  await mkdir(folder);
  const fixtures = join(projectRoot, 'tests', 'fixtures', 'office');
  report = join(folder, 'quarterly report.docx');
  deck = join(folder, 'board deck.pptx');
  await copyFile(join(fixtures, 'three-pages.docx'), report);
  await copyFile(join(fixtures, 'three-slides.pptx'), deck);
  ({ app, page, profile } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('without LibreOffice, the tab says what it needs and a file waits for it', async () => {
  await openTab();
  await expect(notice()).toContainText(
    'Office → PDF runs on LibreOffice, which you install yourself; this app does not download it.',
  );

  const added = await page.evaluate(
    (path) => window.api.queue.add('office-to-pdf', [path]),
    report,
  );
  expect(added).toMatchObject({ added: 1, unsupported: 0 });
  await mainButton('Convert 1 file').click();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await expect(page.getByTestId('next-step')).toHaveText(
    '1 file needs LibreOffice. Install it, choose it on the Add-Ons page, then come back and try again.',
  );
  expect(existsSync(join(folder, 'output'))).toBe(false);
});

test('the card takes only your own copy, and checks its version', async () => {
  await notice().getByRole('button', { name: 'Open Add-Ons' }).click();
  await expect(card()).toBeVisible();
  await expect(card().getByTestId('addon-status')).toHaveText('Not installed');
  await expect(card().getByTestId('addon-own-only')).toContainText(
    'LibreOffice is about 350 MB, too large for this app to download and keep for you',
  );
  await expect(card().getByRole('button', { name: /Download and install/ })).toHaveCount(0);
  await expect(card().getByRole('button', { name: 'Import from a file…' })).toHaveCount(0);

  test.skip(!soffice, NO_SOFFICE);
  const { stdout } = await run(soffice!.program, ['--version'], { windowsHide: true });
  const version = /^LibreOffice(?:Dev)? (\d+(?:\.\d+){1,3})\b/m.exec(stdout)?.[1];
  expect(version).toBeTruthy();

  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, soffice!.launcher);
  await card().getByRole('button', { name: 'Use my own copy…' }).click();
  if (isOlder(version!, MIN_VERSION)) {
    await expect(card().getByRole('alert')).toHaveText(
      `LibreOffice ${version} is too old to be used safely: version ${MIN_VERSION} or newer is needed. Nothing was changed.`,
      { timeout: 30_000 },
    );
    await expect(card().getByTestId('addon-status')).toHaveText('Not installed');
    await page.screenshot({ path: test.info().outputPath('office-addon-too-old.png') });
  } else {
    await expect(card().getByTestId('addon-status')).toHaveText('Installed', { timeout: 30_000 });
    await expect(card()).toContainText(version!);
  }
});

test('with LibreOffice, a Word file and a PowerPoint file become PDFs', async () => {
  test.skip(!soffice, NO_SOFFICE);
  test.setTimeout(4 * 60_000);
  const { stdout } = await run(soffice!.program, ['--version'], { windowsHide: true });
  const version = /^LibreOffice(?:Dev)? (\d+(?:\.\d+){1,3})\b/m.exec(stdout)![1]!;

  if (isOlder(version, MIN_VERSION)) {
    // The copy on this computer is too old for the card to take (see the test
    // before), but it still shows what the tool does: it is recorded as
    // chosen, as the card would after a good answer, and the app started
    // again to read it. The queue is forgotten on quit, so the files are
    // added again.
    await app.close();
    const stateFile = join(profile, 'addons', 'state.json');
    const state = existsSync(stateFile)
      ? (JSON.parse(await readFile(stateFile, 'utf8')) as Record<string, unknown>)
      : {};
    state.libreoffice = {
      source: 'own',
      version,
      verified: false,
      programs: { soffice: soffice!.program },
    };
    await mkdir(join(profile, 'addons'), { recursive: true });
    await writeFile(stateFile, JSON.stringify(state, null, 2));
    ({ app, page, profile } = await launchApp(dir));
    await openTab();
    await expect(notice()).toHaveCount(0);
    const added = await page.evaluate(
      (paths) => window.api.queue.add('office-to-pdf', paths),
      [report, deck],
    );
    expect(added).toMatchObject({ added: 2, unsupported: 0 });
    await mainButton('Convert 2 files').click();
  } else {
    // Chosen on the card in place: the waiting file is tried again. The queue
    // still holds it, so there is no empty drop zone to wait for.
    await nav('PDF').click();
    await page.getByRole('tab', { name: 'Office → PDF' }).click();
    await expect(notice()).toHaveCount(0);
    await expect(page.getByTestId('next-step')).toHaveText(
      '1 file left out earlier will be tried again with this LibreOffice.',
    );
    await page.evaluate((path) => window.api.queue.add('office-to-pdf', [path]), deck);
    await mainButton('Convert 2 files').click();
  }

  await expect(pill('Converted')).toHaveCount(2, { timeout: 3 * 60_000 });
  await expect(page.getByText('3 pages.', { exact: true })).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('office-to-pdf-done.png') });

  const out = join(folder, 'output');
  expect((await readdir(out)).sort()).toEqual(['board deck.pdf', 'quarterly report.pdf']);
  for (const name of ['board deck.pdf', 'quarterly report.pdf']) {
    const pdf = join(out, name);
    expect((await readFile(pdf)).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect((await qpdf('--show-npages', pdf)).stdout.trim()).toBe('3');
  }
});
