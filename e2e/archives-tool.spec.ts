import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { readTree, writeTree, type TreeEntry } from '../tests/helpers/seven-zip';
import { makeZip } from '../tests/helpers/zip';
import { launchApp } from './launch';

// The Archives page, through the real window: a folder goes into a ZIP, the
// ZIP comes back out as the same folder, and the originals are never touched.
// A ZIP with a password asks for it and opens once it is typed. None of it
// needs the 7-Zip add-on.

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let folder: string;
let lockedZip: string;

/** Test passwords: each is looked for in the profile at the end. */
const PASSWORD = 'clé-extraite-8M';
const WRONG = 'not-the-key-2P';

const when = new Date(2023, 4, 17, 10, 42, 6);
const tree: TreeEntry[] = [
  { name: 'report.txt', text: 'the quarterly report\n'.repeat(300), date: when },
  { name: 'photo.jpg', text: 'pretend JPEG data', date: when },
  { name: 'données été 文件.txt', text: 'accents and 文件', date: when },
  { name: 'drafts/' },
  { name: 'drafts/plan.txt', text: 'the plan', date: when },
  { name: 'drafts/old/' },
  { name: 'drafts/old/v1.txt', text: 'first draft', date: when },
];

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const tab = (name: string) => page.getByRole('tab', { name, exact: true });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const nextStep = () => page.getByTestId('next-step');

/** Every file under `root` (but its output folder) with a fingerprint of its bytes. */
async function fingerprints(root: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readTree(root)) {
    if (entry.name.startsWith('output/') || entry.name.endsWith('/')) continue;
    found[entry.name] = createHash('sha256')
      .update(await readFile(join(root, ...entry.name.split('/'))))
      .digest('hex');
  }
  return found;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-archives-tool-'));
  folder = join(dir, 'Client handover');
  await writeTree(folder, tree);
  await mkdir(join(dir, 'Locked'));
  lockedZip = join(dir, 'Locked', 'private.zip');
  await makeZip(lockedZip, [
    { name: 'public.txt', text: 'anyone may read this' },
    { name: 'private/', date: when },
    { name: 'private/secret.txt', text: 'only with the key\n'.repeat(50), password: PASSWORD },
  ]);
  ({ app, page, profile } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('zips a folder, then extracts the ZIP into the same folder again', async () => {
  const before = await fingerprints(folder);

  await nav('Archives').click();
  await expect(tab('Create ZIP')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Drop files or folders here')).toBeVisible();
  await expect(page.getByText('Any kind of file')).toBeVisible();

  const added = await page.evaluate(
    (path) => window.api.queue.add('archive-create', [path]),
    folder,
  );
  expect(added).toMatchObject({ added: 5, unsupported: 0 });
  await page.getByLabel('ZIP file name').fill('handover');
  await page.getByLabel('ZIP file name').press('Enter');
  await mainButton('Zip 5 files').click();
  await expect(pill('Zipped')).toHaveCount(5);
  await page.screenshot({ path: test.info().outputPath('archives-tool-1-zipped.png') });

  // Next to the first file, like every tool that makes one file of many.
  const out = join(folder, 'output');
  const zip = join(out, 'handover.zip');
  expect(await readdir(out)).toEqual(['handover.zip']);

  await tab('Extract').click();
  await expect(page.getByText('Drop archives or folders here')).toBeVisible();
  await expect(
    page.getByText('ZIP, 7z, RAR, TAR, GZ, BZ2, XZ, ZST, ISO, CAB and more'),
  ).toBeVisible();
  const queued = await page.evaluate(
    (path) => window.api.queue.add('archive-extract', [path]),
    zip,
  );
  expect(queued).toMatchObject({ added: 1, unsupported: 0 });
  await mainButton('Extract 1 archive').click();
  await expect(pill('Extracted')).toHaveCount(1);
  await expect(page.getByText('5 files.')).toBeVisible();
  await expect(page.getByTestId('next-step')).toHaveText(
    'Each archive is in a folder named after it, in the "output" folder next to the original. The archive is unchanged.',
  );
  await page.screenshot({ path: test.info().outputPath('archives-tool-2-extracted.png') });

  // The folder that was zipped, inside a folder named after the ZIP: the same
  // names, the same bytes, the same times.
  const unpacked = join(out, 'output', 'handover');
  expect(await readdir(join(out, 'output'))).toEqual(['handover']);
  expect(await readdir(unpacked)).toEqual(['Client handover']);
  const found = await readTree(join(unpacked, 'Client handover'));
  const expected = [...tree].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  expect(found.map((entry) => entry.name)).toEqual(expected.map((entry) => entry.name));
  for (const entry of found) {
    const original = tree.find((candidate) => candidate.name === entry.name)!;
    expect(entry.text, entry.name).toBe(original.text);
    if (original.date) {
      expect(Math.abs(entry.date!.getTime() - when.getTime()), entry.name).toBeLessThanOrEqual(
        2000,
      );
    }
  }
  expect(existsSync(`${unpacked}.partial`)).toBe(false);

  // The originals, and the ZIP itself, are as they were.
  expect(await fingerprints(folder)).toEqual(before);
});

test('a ZIP with a password asks for it, and opens once it is typed', async () => {
  await tab('Extract').click();
  const box = page.getByLabel('Password', { exact: true });
  await expect(box).toBeVisible();
  await expect(box).toHaveAttribute('placeholder', 'If an archive has one');
  // Most archives have none: the box waits rather than taking the caret.
  await expect(box).not.toBeFocused();
  await expect(page.getByText(/never saved, and forgotten when you close the app/)).toBeVisible();

  const queued = await page.evaluate(
    (path) => window.api.queue.add('archive-extract', [path]),
    lockedZip,
  );
  expect(queued).toMatchObject({ added: 1, unsupported: 0 });
  await mainButton('Extract 1 archive').click();
  await expect(pill('Locked')).toHaveCount(1);
  await expect(page.getByText('Type its password above.')).toBeVisible();
  await expect(nextStep()).toHaveText(
    '1 archive needs a password. Type it above, then press Enter.',
  );
  // The caret is where the password goes, and nothing was unpacked.
  await expect(box).toBeFocused();
  const out = join(dir, 'Locked', 'output');
  expect(existsSync(join(out, 'private'))).toBe(false);
  await page.screenshot({ path: test.info().outputPath('archives-tool-3-locked.png') });

  await page.keyboard.type(WRONG);
  await expect(mainButton('Try 1 archive again')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(pill('Wrong password')).toHaveCount(1);
  await expect(page.getByText('The password did not open this file.')).toBeVisible();
  await expect(nextStep()).toHaveText(
    'That password did not open 1 archive. Type another above, then press Enter.',
  );
  expect(existsSync(join(out, 'private'))).toBe(false);
  // Another archive opened, so a second box is offered, already focused.
  await expect(page.getByRole('textbox', { name: 'Password 2' })).toBeFocused();
  await expect(mainButton('Extract')).toBeDisabled();

  await page.keyboard.type(PASSWORD);
  await expect(mainButton('Try 1 archive again')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(pill('Extracted')).toHaveCount(2);
  await expect(pill('Wrong password')).toHaveCount(0);
  await expect(nextStep()).toHaveText(
    'Each archive is in a folder named after it, in the "output" folder next to the originals. The archives are unchanged.',
  );
  await page.screenshot({ path: test.info().outputPath('archives-tool-4-unlocked.png') });

  const unpacked = join(out, 'private');
  expect(await readFile(join(unpacked, 'public.txt'), 'utf8')).toBe('anyone may read this');
  expect(await readFile(join(unpacked, 'private', 'secret.txt'), 'utf8')).toBe(
    'only with the key\n'.repeat(50),
  );
  expect(existsSync(`${unpacked}.partial`)).toBe(false);
});

test('the passwords typed were never written to disk', async () => {
  // Close first, so that everything the app means to save has been saved.
  await app.close();
  const needles = [PASSWORD, WRONG].flatMap((password) => [
    Buffer.from(password, 'utf8'),
    Buffer.from(password, 'utf16le'),
  ]);
  const hits: string[] = [];
  let scanned = 0;
  const walk = async (where: string): Promise<void> => {
    for (const entry of await readdir(where, { withFileTypes: true })) {
      const path = join(where, entry.name);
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
});
