import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './launch';

// The real thing: the app downloads the add-on from the project's releases on
// GitHub, exactly as a user's copy would. It goes online and fetches tens of
// megabytes, so it only runs when asked for:
//
//   FILE_UTILS_LIVE_DOWNLOAD=1 npx playwright test e2e/addons-live.spec.ts
//
// Run it after publishing a new add-on release (see the README), against a
// build from source and against a packaged one. It installs into a throwaway
// profile, which is deleted afterwards.

const live = process.env.FILE_UTILS_LIVE_DOWNLOAD === '1';
const run = promisify(execFile);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;

test.describe.configure({ mode: 'serial' });
test.skip(!live, 'set FILE_UTILS_LIVE_DOWNLOAD=1 to download the real add-on from GitHub');

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-live-'));
  // No stand-in mirror here, whatever the environment says.
  delete process.env.FILE_UTILS_ADDON_MIRROR;
  ({ app, page, profile } = await launchApp(dir));
  await page.getByRole('navigation').getByRole('button', { name: 'Add-Ons' }).click();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('downloads the pinned ffmpeg from GitHub, checks it and switches it on', async () => {
  test.setTimeout(15 * 60_000);
  const card = page.getByTestId('addon-ffmpeg');
  await expect(card).toContainText('from github.com');

  await card.getByRole('button', { name: /Download and install/ }).click();
  await expect(card.getByTestId('addon-status')).toHaveText('Installed', {
    timeout: 14 * 60_000,
  });
  await expect(card).toContainText(
    'Downloaded by this app. Its fingerprint matched the one this app expects.',
  );
  await page.screenshot({ path: test.info().outputPath('addons-live-installed.png') });
});

test('downloads the pinned 7-Zip the same way', async () => {
  test.setTimeout(5 * 60_000);
  const card = page.getByTestId('addon-7zip');
  await expect(card).toContainText('from github.com');

  await card.getByRole('button', { name: /Download and install/ }).click();
  await expect(card.getByTestId('addon-status')).toHaveText('Installed', {
    timeout: 4 * 60_000,
  });
  await expect(card).toContainText(
    'Downloaded by this app. Its fingerprint matched the one this app expects.',
  );
});

test('it talked to GitHub and its file servers over HTTPS, and to nobody else', async () => {
  const log = await app.evaluate(
    () =>
      (globalThis as unknown as { __FILE_UTILS_NETLOG__: { blocked: string[]; allowed: string[] } })
        .__FILE_UTILS_NETLOG__,
  );
  expect(log.blocked).toEqual([]);
  expect(log.allowed).toContain('https://github.com');
  for (const contacted of log.allowed) {
    const url = new URL(contacted);
    expect(url.protocol, contacted).toBe('https:');
    expect(
      url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com'),
      contacted,
    ).toBe(true);
  }
  console.log(`contacted: ${Array.from(new Set(log.allowed)).join(', ')}`);
});

test('the installed ffmpeg really works', async () => {
  const [folder] = (await readdir(join(profile, 'addons'))).filter((name) =>
    /^ffmpeg-[0-9a-f]{12}$/.test(name),
  );
  const ffmpeg = join(profile, 'addons', folder!, 'bin', exe('ffmpeg'));
  const ffprobe = join(profile, 'addons', folder!, 'bin', exe('ffprobe'));
  expect(existsSync(ffmpeg)).toBe(true);

  const { stdout } = await run(ffmpeg, ['-version'], { windowsHide: true });
  expect(stdout).toMatch(/^ffmpeg version \S+ Copyright .* the FFmpeg developers/m);
  console.log(stdout.split('\n')[0]);

  // One second of test pattern, encoded with the H.264 encoder the Video tool
  // will rely on, then read back.
  const clip = join(dir, 'clip.mp4');
  await run(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=320x240:rate=10',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ],
    { windowsHide: true },
  );
  expect((await stat(clip)).size).toBeGreaterThan(1000);
  const probe = await run(
    ffprobe,
    ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', clip],
    { windowsHide: true },
  );
  expect(probe.stdout.trim()).toBe('h264,320,240');
});
