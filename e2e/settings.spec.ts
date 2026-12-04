import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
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
