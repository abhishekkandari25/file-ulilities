import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { binFolderName } from '../src/shared/platform';
import { launchApp, projectRoot } from './launch';

// The resource monitor in the side bar: the live readout, the panel it opens,
// what the monitor itself costs, and a helper program (ffmpeg) showing up in
// it while a video is converted. That last part needs an ffmpeg: the one the
// unit tests unpack (tests/helpers/ffmpeg.ts), or the mirror file that
// `node scripts/build-addon-mirror.mjs --addon=ffmpeg` leaves in release-addons/.

const run = promisify(execFile);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;

const meter = () => page.getByRole('button', { name: 'CPU and memory use' });
const readout = () => page.getByTestId('resource-readout');
const panel = () => page.getByRole('dialog', { name: 'Resource use' });
const row = (name: string | RegExp) => panel().getByRole('rowheader', { name });
const card = () => page.getByTestId('addon-ffmpeg');
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });

/** CPU time of each Electron process of the app so far, in seconds, by pid and start. */
const appCpuSeconds = (): Promise<Record<string, { type: string; seconds: number }>> =>
  app.evaluate(({ app: electronApp }) =>
    Object.fromEntries(
      electronApp
        .getAppMetrics()
        .map((metric) => [
          `${metric.pid}:${metric.creationTime}`,
          { type: metric.type, seconds: metric.cpu.cumulativeCPUUsage ?? 0 },
        ]),
    ),
  );

/**
 * Cores' worth of CPU the app used over `ms`, by process type. Only processes
 * there at both ends count: one that started meanwhile (Chromium starts and
 * stops its own helpers) would bring all of its start-up time with it.
 */
async function cpuOver(ms: number): Promise<{ total: number; byType: Record<string, number> }> {
  const before = await appCpuSeconds();
  const start = Date.now();
  await page.waitForTimeout(ms);
  const after = await appCpuSeconds();
  const wall = (Date.now() - start) / 1000;
  const byType: Record<string, number> = {};
  let total = 0;
  for (const [key, now] of Object.entries(after)) {
    const then = before[key];
    if (!then) continue;
    const rate = (now.seconds - then.seconds) / wall;
    byType[now.type] = +((byType[now.type] ?? 0) + rate).toFixed(5);
    total += rate;
  }
  return { total, byType };
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-monitor-'));
  ({ app, page, profile } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('the side bar shows live processor and memory use', async () => {
  await expect(meter()).toBeVisible();
  await expect(meter()).toHaveAttribute('aria-expanded', 'false');
  await expect(meter()).toHaveAttribute('aria-haspopup', 'dialog');
  // A figure for both once two readings have been compared.
  await expect(readout()).toHaveText(/^CPU\s*\d+(\.\d)?%\s*·\s*\d+(\.\d+)? (MB|GB)$/);
  await expect(meter()).toHaveAccessibleDescription(
    /^Processor \d+(\.\d)?%, memory \d+(\.\d+)? (MB|GB)$/,
  );
  // Nothing announces each reading.
  await expect(page.locator('nav [aria-live]')).toHaveCount(0);

  // It keeps moving.
  const first = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const off = window.api.on.monitorSnapshot((snapshot) => {
          off();
          resolve(snapshot.at);
        });
      }),
  );
  expect(first).toBeGreaterThan(0);
});

test('the panel lists the parts of the app, and closes the usual ways', async () => {
  await meter().click();
  await expect(panel()).toBeVisible();
  await expect(meter()).toHaveAttribute('aria-expanded', 'true');
  await expect(panel()).toBeFocused();
  await expect(row('This window')).toBeVisible();
  await expect(row('App core')).toBeVisible();
  await expect(
    panel().getByText(
      'Share of this computer’s processor and the memory this app holds. Helper programs like ffmpeg are included.',
    ),
  ).toBeVisible();
  // Every row has a processor and a memory figure.
  const cells = panel().locator('tbody tr');
  expect(await cells.count()).toBeGreaterThanOrEqual(2);
  for (const text of await cells.allInnerTexts()) {
    expect(text).toMatch(/(\d+(\.\d)?%|—)\s+\d+(\.\d+)? (B|KB|MB|GB)$/);
  }

  // Escape closes it and gives the focus back.
  await page.keyboard.press('Escape');
  await expect(panel()).toHaveCount(0);
  await expect(meter()).toBeFocused();

  // So does a click elsewhere.
  await meter().click();
  await expect(panel()).toBeVisible();
  await page.getByText('Local only. Nothing leaves this computer.').click();
  await expect(panel()).toHaveCount(0);

  // And the close button.
  await meter().click();
  await panel().getByRole('button', { name: 'Close' }).click();
  await expect(panel()).toHaveCount(0);
  await expect(meter()).toBeFocused();

  // Left open for a while, its charts fill in.
  await meter().click();
  await page.waitForTimeout(8_000);
  await expect(
    panel().getByRole('img', { name: /^Processor over the last minute, peak / }),
  ).toBeVisible();
  await expect(
    panel().getByRole('img', { name: /^Memory over the last minute, peak / }),
  ).toBeVisible();
  await panel().screenshot({ path: test.info().outputPath('monitor-panel.png') });
  await page.screenshot({ path: test.info().outputPath('monitor-window.png') });
  await page.keyboard.press('Escape');
});

test('what the monitor itself costs', async () => {
  test.setTimeout(150_000);
  const cores = cpus().length;
  // Electron's own metrics call, which every reading makes.
  const call = await app.evaluate(({ app: electronApp }) => {
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (let i = 0; i < 200; i += 1) electronApp.getAppMetrics();
    const used = process.cpuUsage(cpu);
    return {
      wallMs: (performance.now() - start) / 200,
      cpuMs: (used.user + used.system) / 1000 / 200,
    };
  });

  const levels = ['off', 'summary', 'detail'] as const;
  const watch = (level: (typeof levels)[number]) =>
    page.evaluate((value) => window.api.monitor.watch(value), level);
  // Two rounds of each, the lower kept: anything else the app or the system
  // happens to do only ever adds.
  const rounds: Record<string, Array<{ total: number; byType: Record<string, number> }>> = {};
  for (let round = 0; round < 2; round += 1) {
    for (const level of levels) {
      await watch(level);
      await page.waitForTimeout(2_000);
      (rounds[level] ??= []).push(await cpuOver(15_000));
    }
  }
  await watch('summary');
  const low = (level: string): number => Math.min(...rounds[level]!.map((r) => r.total));

  // As a share of the whole computer, the way the monitor shows it.
  const share = (cpuCores: number): number => (100 * cpuCores) / cores;
  const report = {
    cores,
    getAppMetricsCallMs: call,
    appPercentOfOneCore: Object.fromEntries(
      levels.map((level) => [level, rounds[level]!.map((r) => +(100 * r.total).toFixed(3))]),
    ),
    byType: rounds,
    monitorCostPercentOfComputer: {
      summary: +share(low('summary') - low('off')).toFixed(3),
      detail: +share(low('detail') - low('off')).toFixed(3),
    },
  };
  console.log(`monitor cost: ${JSON.stringify(report)}`);
  test.info().annotations.push({ type: 'monitor cost', description: JSON.stringify(report) });
  expect(share(low('summary') - low('off'))).toBeLessThan(1);
  expect(share(low('detail') - low('off'))).toBeLessThan(1);
});

test('a helper program shows while a video is converted', async () => {
  test.setTimeout(6 * 60_000);
  const catalog = JSON.parse(
    await readFile(join(projectRoot, 'src', 'main', 'addons', 'catalog.json'), 'utf8'),
  ) as {
    ffmpeg?: { release: string; targets: Record<string, { file: string; sha256: string }> };
  };
  const pinned = catalog.ffmpeg;
  const target = pinned?.targets[binFolderName(process.platform, process.arch)];
  const unpacked = target
    ? join(tmpdir(), `fu-test-ffmpeg-${target.sha256.slice(0, 12)}`, 'bin', exe('ffmpeg'))
    : null;
  const mirrorFile =
    pinned && target ? join(projectRoot, 'release-addons', pinned.release, target.file) : null;
  const own = unpacked && existsSync(unpacked) ? unpacked : null;
  test.skip(
    !own && !(mirrorFile && existsSync(mirrorFile)),
    'needs ffmpeg: run the unit tests of the Video tool, or scripts/build-addon-mirror.mjs --addon=ffmpeg',
  );

  await nav('Add-Ons').click();
  await expect(card()).toBeVisible();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, own ?? mirrorFile!);
  await card()
    .getByRole('button', { name: own ? 'Use my own copy…' : 'Import from a file…' })
    .click();
  await expect(card().getByTestId('addon-status')).toHaveText('Installed', { timeout: 4 * 60_000 });

  let ffmpeg = own;
  if (!ffmpeg) {
    const [home] = (await readdir(join(profile, 'addons'))).filter((name) =>
      /^ffmpeg-[0-9a-f]{12}$/.test(name),
    );
    ffmpeg = join(profile, 'addons', home!, 'bin', exe('ffmpeg'));
  }

  // Half a minute of full-HD picture: long enough to be seen converting.
  const folder = join(dir, 'Clips');
  await mkdir(folder);
  const clip = join(folder, 'long clip.mp4');
  await run(
    ffmpeg,
    [
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=30:size=1920x1080:rate=30',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      clip,
    ],
    { windowsHide: true },
  );

  await nav('Video').click();
  const added = await page.evaluate((path) => window.api.queue.add('video', [path]), clip);
  expect(added).toMatchObject({ added: 1 });
  await page
    .locator('footer')
    .getByRole('button', { name: 'Convert 1 video', exact: true })
    .click();

  await meter().click();
  await expect(row(/^ffmpeg for Video$/)).toBeVisible({ timeout: 30_000 });
  await expect(row('Working on Video')).toBeVisible();
  // Its figures come from the system, not from Electron.
  await expect(
    panel()
      .locator('tbody tr')
      .filter({ has: page.getByRole('rowheader', { name: /^ffmpeg for Video$/ }) }),
  ).toHaveText(/ffmpeg for Video\s*\d+(\.\d)?%\s*\d+(\.\d+)? (MB|GB)/, { timeout: 10_000 });
  await panel().screenshot({ path: test.info().outputPath('monitor-panel-ffmpeg.png') });

  await page.evaluate(() => window.api.batch.cancel('video'));
  await expect(row(/^ffmpeg/)).toHaveCount(0, { timeout: 30_000 });
  await page.keyboard.press('Escape');
});
