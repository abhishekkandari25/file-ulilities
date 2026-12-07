import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { configure, TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { binFolderName } from '../src/shared/platform';
import { makeRar } from '../tests/helpers/rar';
import { launchApp, projectRoot } from './launch';

// Unlock on a RAR archive, through the real window: what it says without the
// 7-Zip add-on, and what it does once the add-on is there.
//
// Installing the real 7-Zip needs the mirror file, which
// `node scripts/build-addon-mirror.mjs --addon=7zip` leaves in release-addons/.
// Without it those tests are skipped.

configure({ useWebWorkers: false });

const PASSWORD = 'rar-key-9K';

let app: ElectronApplication;
let page: Page;
let dir: string;
let folder: string;
let archive: string;
let before: string;
let mirrorFile: string | null = null;

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const card = () => page.getByTestId('addon-7zip');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-archives-'));
  folder = join(dir, 'From a client');
  await mkdir(folder);
  archive = join(folder, 'handover.rar');
  await makeRar(
    archive,
    [
      { name: 'notes/' },
      { name: 'notes/read me.txt', text: 'kept inside a locked RAR' },
      { name: 'données.txt', text: 'accents and 文件' },
    ],
    { password: PASSWORD, hideNames: true },
  );
  before = await sha(archive);

  const catalog = JSON.parse(
    await readFile(join(projectRoot, 'src', 'main', 'addons', 'catalog.json'), 'utf8'),
  ) as { '7zip'?: { release: string; targets: Record<string, { file: string }> } };
  const pinned = catalog['7zip'];
  const target = pinned?.targets[binFolderName(process.platform, process.arch)];
  if (pinned && target) {
    const local = join(projectRoot, 'release-addons', pinned.release, target.file);
    if (existsSync(local)) mirrorFile = local;
  }

  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('without the add-on, a RAR says what it needs and nothing is written', async () => {
  await nav('Unlock').click();
  await expect(page.getByText('PDF, Word, Excel, PowerPoint, ZIP, 7z and RAR')).toBeVisible();
  const added = await page.evaluate((path) => window.api.queue.add('unlock', [path]), archive);
  expect(added).toMatchObject({ added: 1, unsupported: 0 });

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await mainButton('Unlock 1 file').click();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await expect(page.getByTestId('next-step')).toHaveText(
    '1 archive needs the 7-Zip add-on, which opens 7z and RAR. Install it on the Add-Ons page, then come back and try again.',
  );
  await page.screenshot({ path: test.info().outputPath('archives-1-needs-add-on.png') });
  expect(existsSync(join(folder, 'output', 'handover.zip'))).toBe(false);
});

test('the Add-Ons page offers 7-Zip beside ffmpeg, and installs it from a file', async () => {
  await nav('Add-Ons').click();
  await expect(card()).toBeVisible();
  await expect(page.getByTestId('addon-ffmpeg')).toBeVisible();
  await expect(card()).toContainText('Archive engine (7-Zip)');
  await expect(card()).toContainText('Opens RAR, 7z and other archives.');
  await expect(card().getByTestId('addon-status')).toHaveText('Not installed');
  await page.screenshot({ path: test.info().outputPath('archives-2-add-ons.png') });

  test.skip(!mirrorFile, 'run scripts/build-addon-mirror.mjs --addon=7zip to get the mirror file');
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, mirrorFile!);
  await card().getByRole('button', { name: 'Import from a file…' }).click();
  await expect(card().getByTestId('addon-status')).toHaveText('Installed', { timeout: 120_000 });
  await expect(card()).toContainText(/7zz? \d+\.\d+/);
  await expect(card()).toContainText(
    'Imported from a file. Its fingerprint matched the one this app expects.',
  );
  await page.screenshot({ path: test.info().outputPath('archives-3-installed.png') });
});

test('with the add-on, the same RAR is tried again and comes back as a ZIP', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by the previous test');
  await nav('Unlock').click();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await mainButton('Try 1 file again').click();

  await expect(pill('Unlocked')).toHaveCount(1);
  await expect(
    page.getByText('Saved as a ZIP archive, because only WinRAR itself can write RAR.'),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('archives-4-unlocked.png') });

  // The copy opens with no password, in a different program from the one that wrote it.
  const out = join(folder, 'output');
  const reader = new ZipReader(
    new Uint8ArrayReader(new Uint8Array(await readFile(join(out, 'handover.zip')))),
  );
  const found = new Map<string, string | null>();
  for (const entry of await reader.getEntries()) {
    expect(entry.encrypted, entry.filename).toBe(false);
    found.set(entry.filename, entry.directory ? null : await entry.getData(new TextWriter()));
  }
  await reader.close();
  expect(Object.fromEntries(found)).toEqual({
    'notes/': null,
    'notes/read me.txt': 'kept inside a locked RAR',
    'données.txt': 'accents and 文件',
  });

  // Nothing half-made is left, and the original still has its password.
  expect(await readdir(out)).toEqual(['handover.zip']);
  expect(await sha(archive)).toBe(before);
});
