import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp } from './launch';

// Settings are saved a moment after a change, so that typing stays smooth. A
// change made just before the app closes must be saved all the same.

let dir: string;

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-settings-'));
});

test.afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('a change made just before quitting is kept', async () => {
  const { app, page, profile } = await launchApp(dir);
  try {
    await page.getByRole('navigation').getByRole('button', { name: 'Watermark' }).click();
    await page.getByLabel('Watermark text').fill('Typed at the last moment');
    await page.getByLabel('Text colour').selectOption('red');
  } finally {
    // No waiting: the app quits while the save is still pending.
    await app.close();
  }

  const saved = JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'));
  expect(saved.toolOptions.watermark).toMatchObject({
    text: 'Typed at the last moment',
    color: 'red',
  });

  // And it is what the app shows when it starts again.
  const again = await launchApp(dir);
  try {
    await again.page.getByRole('navigation').getByRole('button', { name: 'Watermark' }).click();
    await expect(again.page.getByLabel('Watermark text')).toHaveValue('Typed at the last moment');
    await expect(again.page.getByLabel('Text colour')).toHaveValue('red');
  } finally {
    await again.app.close();
  }
});

/**
 * Makes the native picker answer `paths`, and keeps the folder each call was
 * asked to open in (null when the app named none).
 */
async function answerPickerWith(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    const opened: (string | null)[] = [];
    (globalThis as { pickerOpenedIn?: (string | null)[] }).pickerOpenedIn = opened;
    dialog.showOpenDialog = async (...args: unknown[]) => {
      const options = args.at(-1) as { defaultPath?: string } | undefined;
      opened.push(options?.defaultPath ?? null);
      return { canceled: false, filePaths: chosen };
    };
  }, paths);
}

const pickerOpenedIn = (app: ElectronApplication): Promise<(string | null)[]> =>
  app.evaluate(() => (globalThis as { pickerOpenedIn?: (string | null)[] }).pickerOpenedIn ?? []);

test('Add files and Add folder open where the last pick ended, also after a restart', async () => {
  const root = join(dir, 'pickers');
  const photos = join(root, 'Photos');
  const trip = join(root, 'Holidays', 'Trip');
  await mkdir(photos, { recursive: true });
  await mkdir(trip, { recursive: true });
  await writeFile(join(photos, 'a.png'), 'not really a picture');
  await writeFile(join(trip, 'b.png'), 'not really a picture');
  const settingsFile = (profile: string): Promise<{ lastFolder: string | null }> =>
    readFile(join(profile, 'settings.json'), 'utf8').then((text) => JSON.parse(text));

  const first = await launchApp(root);
  try {
    await first.page.getByRole('navigation').getByRole('button', { name: 'Images' }).click();

    // A fresh profile names no folder: the system decides.
    await answerPickerWith(first.app, [join(photos, 'a.png')]);
    await first.page.getByRole('button', { name: 'Add files' }).click();
    await expect.poll(() => pickerOpenedIn(first.app)).toEqual([null]);
    await expect.poll(async () => (await settingsFile(first.profile)).lastFolder).toBe(photos);

    // The next picker, of either kind, opens where the files came from. A
    // picked folder is remembered by the folder it is in.
    await answerPickerWith(first.app, [trip]);
    await first.page.getByRole('button', { name: 'Add folder' }).click();
    await expect.poll(() => pickerOpenedIn(first.app)).toEqual([photos]);
    await expect
      .poll(async () => (await settingsFile(first.profile)).lastFolder)
      .toBe(join(root, 'Holidays'));
  } finally {
    await first.app.close();
  }

  // Remembered across a restart, and a folder that has gone since gives way
  // to the nearest one above it.
  const again = await launchApp(root);
  try {
    await again.page.getByRole('navigation').getByRole('button', { name: 'Images' }).click();
    await answerPickerWith(again.app, [join(photos, 'a.png')]);
    await again.page.getByRole('button', { name: 'Add files' }).click();
    await expect.poll(() => pickerOpenedIn(again.app)).toEqual([join(root, 'Holidays')]);

    await rm(photos, { recursive: true, force: true, maxRetries: 5 });
    await answerPickerWith(again.app, [trip]);
    await again.page.getByRole('button', { name: 'Add folder' }).click();
    await expect.poll(() => pickerOpenedIn(again.app)).toEqual([root]);
  } finally {
    await again.app.close();
  }
});
