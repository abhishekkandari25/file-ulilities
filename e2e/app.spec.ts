import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { launchApp } from './launch';

// Drives the built app (run `npm run build` first; `npm run test:e2e` does both).
// See launch.ts for running the same suite against a packaged build.

// libvips keeps files it has read open, which stops Windows deleting them afterwards.
sharp.cache(false);

// Optional: a real HEIC photo. HEVC cannot be encoded here, so none is generated.
const heicSample = process.env.FILE_UTILS_HEIC_SAMPLE;
let app: ElectronApplication;
let page: Page;
let dir: string;
let photos: string;
const originals = new Map<string, string>();

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

async function noise(path: string, format: 'jpeg' | 'png', width = 900, height = 600) {
  const image = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#777777',
      noise: { type: 'gaussian', mean: 128, sigma: 35 },
    },
  });
  await (format === 'jpeg' ? image.jpeg({ quality: 96 }) : image.png()).toFile(path);
  originals.set(path, await sha(path));
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-'));
  photos = join(dir, 'Photos');
  await mkdir(join(photos, 'nested'), { recursive: true });
  await noise(join(photos, 'a.jpg'), 'jpeg');
  await noise(join(photos, 'b.png'), 'png', 500, 400);
  await noise(join(photos, 'nested', 'c.jpg'), 'jpeg');
  await writeFile(join(photos, 'notes.txt'), 'not an image');

  // Very low quality, so re-encoding it in another format comes out larger.
  await mkdir(join(dir, 'convert'));
  await sharp({
    create: {
      width: 400,
      height: 300,
      channels: 3,
      background: '#777777',
      noise: { type: 'gaussian', mean: 128, sigma: 45 },
    },
  })
    .jpeg({ quality: 5 })
    .toFile(join(dir, 'convert', 'rough.jpg'));
  await writeFile(
    join(dir, 'convert', 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#1050c0"/></svg>',
  );

  ({ app, page } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

test('shows the workspace', async () => {
  for (const label of [
    'Images',
    'Unlock',
    'Protect',
    'Watermark',
    'PDF',
    'Video',
    'Archives',
    'Audio',
    'Spreadsheets',
    'Add-Ons',
  ]) {
    await expect(page.getByRole('navigation').getByRole('button', { name: label })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('1-empty.png') });
});

test('processes a folder: outputs beside originals, originals untouched', async () => {
  const added = await page.evaluate((path) => window.api.queue.add('images', [path]), photos);
  expect(added).toEqual({
    added: 3,
    duplicates: 0,
    unsupported: 1,
    truncated: false,
    skippedFolders: 0,
  });
  await expect(page.getByRole('row')).toHaveCount(4); // header + 3 files
  await page.screenshot({ path: test.info().outputPath('2-queued.png') });

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByText('Done', { exact: true })).toHaveCount(3);
  await expect(page.getByText(/3 files · 3 done · saved/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('3-done.png') });

  for (const output of ['output/a.jpg', 'output/b.png', 'nested/output/c.jpg']) {
    expect(existsSync(join(photos, output)), output).toBe(true);
    expect(existsSync(join(photos, `${output}.partial`)), `${output}.partial`).toBe(false);
  }
  for (const [path, hash] of originals) expect(await sha(path), path).toBe(hash);
});

test('a second pass never picks up its own output folders', async () => {
  const again = await page.evaluate((path) => window.api.queue.add('images', [path]), photos);
  // Photos/output and Photos/nested/output now exist and are stepped over.
  expect(again).toMatchObject({ added: 0, duplicates: 3, skippedFolders: 2 });
});

test('converts to another format even when the file comes out larger', async () => {
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByText('Drop images or folders here')).toBeVisible();

  await page.getByLabel('Output format').selectOption('webp');
  await page.evaluate(
    (paths) => window.api.queue.add('images', paths),
    [join(dir, 'convert', 'rough.jpg'), join(dir, 'convert', 'logo.svg')],
  );
  await page.getByRole('button', { name: 'Start' }).click();
  // Before the fix the JPEG row ended as "Skipped: not smaller than the original".
  await expect(page.getByText('Done', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Skipped', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('convert.png') });

  const original = await stat(join(dir, 'convert', 'rough.jpg'));
  const converted = await stat(join(dir, 'convert', 'output', 'rough.webp'));
  expect(converted.size).toBeGreaterThan(original.size);
  expect(existsSync(join(dir, 'convert', 'output', 'logo.webp'))).toBe(true);
});

test('compression is a separate switch, and "nothing to do" is refused', async () => {
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByLabel('Output format').selectOption('keep');
  await page.getByRole('checkbox', { name: 'On', exact: true }).uncheck();
  await expect(page.getByLabel('Quality', { exact: true })).toHaveCount(0);
  await page.getByRole('checkbox', { name: /Remove metadata/ }).uncheck();

  await page.evaluate(
    (path) => window.api.queue.add('images', [path]),
    join(dir, 'convert', 'rough.jpg'),
  );
  await expect(page.getByText(/Nothing to do yet/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('nothing-to-do.png') });

  // Choosing a format is enough to make it runnable again, still without compressing.
  await page.getByLabel('Output format').selectOption('png');
  await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByText('Done', { exact: true })).toHaveCount(1);
  expect(existsSync(join(dir, 'convert', 'output', 'rough.png'))).toBe(true);

  // Back to the defaults for the tests that follow.
  await page.getByLabel('Preset', { exact: true }).selectOption('compress');
  await page.getByRole('button', { name: 'Clear all' }).click();
});

test('converts a real HEIC photo', async () => {
  test.skip(!heicSample, 'set FILE_UTILS_HEIC_SAMPLE to a .heic file to run this');
  await mkdir(join(dir, 'heic'));
  await copyFile(heicSample!, join(dir, 'heic', 'photo.heic'));

  await page.getByLabel('Output format').selectOption('webp');
  await page.evaluate(
    (path) => window.api.queue.add('images', [path]),
    join(dir, 'heic', 'photo.heic'),
  );
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByText('Done', { exact: true })).toHaveCount(1);
  const meta = await sharp(join(dir, 'heic', 'output', 'photo.webp')).metadata();
  expect(meta.format).toBe('webp');
  expect(meta.width).toBeGreaterThan(0);

  await page.getByLabel('Preset', { exact: true }).selectOption('compress');
  await page.getByRole('button', { name: 'Clear all' }).click();
});

/** Makes the native folder/file picker return `paths`, so the real button can be clicked. */
async function answerPickerWith(paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosen });
  }, paths);
}

const dataRows = () => page.getByRole('rowgroup').getByRole('row');

test('Add folder takes whatever folder is picked, including an output folder', async () => {
  await page.getByRole('tab', { name: 'Combine into PDF' }).click();
  const addFolder = page.getByRole('button', { name: 'Add folder' });
  const notice = page.getByRole('status');

  // The folder converted earlier: its originals are listed, its outputs are
  // stepped over, and the notice says so instead of silently dropping them.
  await answerPickerWith([photos]);
  await addFolder.click();
  await expect(dataRows()).toHaveCount(3);
  await expect(notice).toContainText('Added 3 files');
  await expect(notice).toContainText('2 output folders left out');
  await page.getByRole('button', { name: 'Clear all' }).click();

  // The reported bug: picking the output folder itself (to combine what was
  // just converted) used to add nothing.
  await answerPickerWith([join(photos, 'output')]);
  await addFolder.click();
  await expect(dataRows()).toHaveCount(2);
  await expect(notice).toContainText('Added 2 files');

  // And when a folder really has nothing usable, say so plainly.
  await mkdir(join(dir, 'documents'));
  await writeFile(join(dir, 'documents', 'notes.txt'), 'no images here');
  await answerPickerWith([join(dir, 'documents')]);
  await addFolder.click();
  await expect(notice).toContainText('Nothing added');
  await expect(notice).toContainText('1 file of a type this tool cannot read');
  await expect(dataRows()).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('add-folder-nothing.png') });
});

test('pages can be re-ordered by dragging, and the PDF follows the order shown', async () => {
  // Listed as a.jpg (900×600), b.png (500×400): page sizes tell them apart.
  const pageWidths = async (name: string): Promise<number[]> => {
    const pdf = await PDFDocument.load(await readFile(join(photos, 'output', 'output', name)));
    return pdf.getPages().map((p) => p.getSize().width);
  };
  await expect(dataRows().nth(0)).toContainText('a.jpg');

  // Drag the second row by its handle to above the first.
  await dataRows()
    .nth(1)
    .getByTestId('drag-handle')
    .dragTo(dataRows().nth(0), {
      targetPosition: { x: 120, y: 4 },
    });
  await expect(dataRows().nth(0)).toContainText('b.png');
  await expect(dataRows().nth(1)).toContainText('a.jpg');
  await page.screenshot({ path: test.info().outputPath('4-pdf-reordered.png') });

  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.getByText('combined.pdf', { exact: true })).toBeVisible();
  expect(await pageWidths('combined.pdf')).toEqual([375, 675]);

  // A finished list can be re-ordered and combined again; the first PDF stays.
  await page.getByRole('button', { name: 'Sort by name, A to Z' }).click();
  await expect(dataRows().nth(0)).toContainText('a.jpg');
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.getByText('combined (1).pdf', { exact: true })).toBeVisible();
  expect(await pageWidths('combined (1).pdf')).toEqual([675, 375]);
  expect(await pageWidths('combined.pdf')).toEqual([375, 675]);

  // The arrow buttons do the same job for keyboard users.
  await dataRows().nth(0).getByRole('button', { name: 'Move down' }).click();
  await expect(dataRows().nth(0)).toContainText('b.png');
  await page.screenshot({ path: test.info().outputPath('4-pdf.png') });
});

test('the renderer is sandboxed and validated', async () => {
  const probe = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>;
    let fetchResult = 'reached';
    try {
      await fetch('https://blocked.invalid/');
    } catch {
      fetchResult = 'blocked';
    }
    let badCall = 'accepted';
    try {
      await window.api.queue.add('not-a-tool' as never, []);
    } catch {
      badCall = 'rejected';
    }
    let badPreview = 'accepted';
    try {
      await window.api.watermark.preview({ text: 'x', position: 'left' } as never);
    } catch {
      badPreview = 'rejected';
    }
    // The synchronous save answers false rather than throwing, so the window never hangs.
    const badFlush = window.api.settings.flush({ theme: 'neon' } as never)
      ? 'accepted'
      : 'rejected';
    return {
      hasRequire: typeof w.require !== 'undefined',
      hasProcess: typeof w.process !== 'undefined',
      popup: window.open('https://blocked.invalid/') === null ? 'denied' : 'opened',
      apiKeys: Object.keys(window.api).sort(),
      fetchResult,
      badCall,
      badPreview,
      badFlush,
    };
  });
  expect(probe).toEqual({
    hasRequire: false,
    hasProcess: false,
    popup: 'denied',
    apiKeys: [
      'addons',
      'app',
      'batch',
      'dialog',
      'monitor',
      'on',
      'output',
      'pathForFile',
      'queue',
      'secrets',
      'settings',
      'watermark',
    ],
    fetchResult: 'blocked',
    badCall: 'rejected',
    badPreview: 'rejected',
    badFlush: 'rejected',
  });
  // The rejected save changed nothing.
  expect(await page.evaluate(() => window.api.settings.get().then((s) => s.theme))).not.toBe(
    'neon',
  );
});

test('nothing tried to leave the machine, and the block is live', async () => {
  const readLog = () =>
    app.evaluate(
      () =>
        (globalThis as unknown as { __FILE_UTILS_NETLOG__: { blocked: string[] } })
          .__FILE_UTILS_NETLOG__.blocked,
    );
  // Two full batches have run by now. Nothing should even have been attempted.
  expect(await readLog()).toEqual([]);

  // Prove the session filter is active by asking the main process to fetch.
  // `.invalid` never resolves, so no traffic leaves even if the block failed.
  const outcome = await app.evaluate(async ({ net }) => {
    try {
      await net.fetch('https://blocked.invalid/');
      return 'reached';
    } catch {
      return 'blocked';
    }
  });
  expect(outcome).toBe('blocked');
  expect(await readLog()).toEqual(['https://blocked.invalid']);
});

test('other pages render', async () => {
  // Every tool in the list is built: none says "Soon".
  await expect(page.getByRole('navigation').getByText('Soon')).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', { name: 'Audio' }).click();
  await expect(page.getByText('Drop audio files, videos or folders here')).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: 'About & Privacy' }).click();
  await expect(page.getByText(/Every file is processed on this computer/)).toBeVisible();
  await expect(page.getByText(/Electron \d+/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('5-about.png') });
});

// Last: these replace handlers in the main process for the rest of the run.
test('a start the main process throws on says why, instead of doing nothing', async () => {
  const uncaught: string[] = [];
  page.on('pageerror', (error) => uncaught.push(error.message));
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('batch:start');
    ipcMain.handle('batch:start', () => {
      throw new Error('The engine is gone.');
    });
  });

  // The two pictures combined earlier are still listed, so the PDF can be made again.
  await page.getByRole('navigation').getByRole('button', { name: 'Images' }).click();
  await page.getByRole('tab', { name: 'Combine into PDF' }).click();
  const create = page.getByRole('button', { name: 'Create PDF' });
  await create.click();
  await expect(page.getByRole('status')).toHaveText(
    'Could not start: The engine is gone. Try again, or restart the app.',
  );
  await expect(create).toBeEnabled();
  expect(uncaught).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('start-failed.png') });
});

test('check for updates button displays the app version and opens releases', async () => {
  const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
  const button = page.getByRole('navigation').getByRole('button', { name: /Check for updates/ });
  await expect(button).toBeVisible();
  await expect(button).toContainText(`v${version}`);

  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __openedLinkKeys?: string[] };
    g.__openedLinkKeys = [];
    ipcMain.removeHandler('app:open-link');
    ipcMain.handle('app:open-link', (_event, key: string) => {
      g.__openedLinkKeys!.push(key);
    });
  });

  await button.click();
  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as unknown as { __openedLinkKeys?: string[] }).__openedLinkKeys ?? [],
      ),
    )
    .toEqual(['releases']);
});
