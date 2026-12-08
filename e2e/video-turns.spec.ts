import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { JobStatus } from '../src/shared/jobs';
import { binFolderName } from '../src/shared/platform';
import { launchApp, projectRoot } from './launch';

// Convert and Join on the Video page take turns at the processor, through the
// real window and the real worker pool: a join started during a conversion
// waits for the video being converted, says why, and starts by itself once
// that one video is done, before the conversion's next video.
//
// Installing the real ffmpeg needs the mirror file, which
// `node scripts/build-addon-mirror.mjs --addon=ffmpeg` leaves in release-addons/.
// Without it these tests are skipped.

const run = promisify(execFile);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

const WAIT_FOR_CONVERT =
  'Waiting for the video being converted to finish, so the two do not share the processor.';

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let folder: string;
let mirrorFile: string | null = null;

const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const tab = (name: string) => page.getByRole('tab', { name, exact: true });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const notice = () => page.getByTestId('video-addon-notice');
const card = () => page.getByTestId('addon-ffmpeg');

/** Each row's status by file name, as the main process has it. */
async function statuses(toolId: 'video' | 'video-join'): Promise<Record<string, JobStatus>> {
  const snapshot = await page.evaluate(() => window.api.queue.snapshot());
  return Object.fromEntries(snapshot[toolId].jobs.map((job) => [job.name, job.status]));
}

/** The ffmpeg the app installed into its profile. */
async function installedFfmpeg(): Promise<string> {
  const [home] = (await readdir(join(profile, 'addons'))).filter((name) =>
    /^ffmpeg-[0-9a-f]{12}$/.test(name),
  );
  return join(profile, 'addons', home!, 'bin', exe('ffmpeg'));
}

/** An H.264 and AAC clip of ffmpeg's test pattern, made quickly. */
async function makeClip(ffmpeg: string, path: string, size: string, seconds: number) {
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
      `testsrc2=duration=${seconds}:size=${size}:rate=25`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${seconds}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      path,
    ],
    { windowsHide: true },
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-video-turns-'));
  folder = join(dir, 'Turns');
  await mkdir(folder);

  const catalog = JSON.parse(
    await readFile(join(projectRoot, 'src', 'main', 'addons', 'catalog.json'), 'utf8'),
  ) as { ffmpeg?: { release: string; targets: Record<string, { file: string }> } };
  const pinned = catalog.ffmpeg;
  const target = pinned?.targets[binFolderName(process.platform, process.arch)];
  if (pinned && target) {
    const local = join(projectRoot, 'release-addons', pinned.release, target.file);
    if (existsSync(local)) mirrorFile = local;
  }

  ({ app, page, profile } = await launchApp(dir));
  await expect(page.getByText('Drop images or folders here')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

test('ffmpeg installs from a file', async () => {
  test.skip(
    !mirrorFile,
    'run scripts/build-addon-mirror.mjs --addon=ffmpeg to get the mirror file',
  );
  test.setTimeout(5 * 60_000);
  await nav('Video').click();
  await notice().getByRole('button', { name: 'Open Add-Ons' }).click();
  await expect(card()).toBeVisible();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, mirrorFile!);
  await card().getByRole('button', { name: 'Import from a file…' }).click();
  await expect(card().getByTestId('addon-status')).toHaveText('Installed', { timeout: 4 * 60_000 });
});

test('a join started during a conversion waits for that video, then starts by itself', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by the previous test');
  test.setTimeout(5 * 60_000);
  const ffmpeg = await installedFfmpeg();
  // Long enough, in H.265, that each takes seconds to convert.
  const videos = [join(folder, 'long one.mp4'), join(folder, 'long two.mp4')];
  const clips = [join(folder, 'clip x.mp4'), join(folder, 'clip y.mp4')];
  for (const path of videos) await makeClip(ffmpeg, path, '1280x720', 12);
  for (const path of clips) await makeClip(ffmpeg, path, '320x240', 2);

  await nav('Video').click();
  await tab('Convert').click();
  await expect(notice()).toHaveCount(0);
  await page.evaluate((list) => window.api.queue.add('video', list), videos);
  await page.getByLabel('Preset').selectOption({ label: 'H.265 archive' });
  await mainButton('Convert 2 videos').click();
  await expect(pill('Processing')).toHaveCount(1);
  // Convert's own second video waits for the first, not for another tool.
  await expect(page.getByTestId('slot-wait')).toHaveCount(0);

  await tab('Join').click();
  await page.evaluate((list) => window.api.queue.add('video-join', list), clips);
  await mainButton('Join 2 clips').click();
  // A worker is free, but the join waits for the video being converted, and says so.
  await expect(page.getByTestId('slot-wait')).toHaveText(WAIT_FOR_CONVERT);
  await expect(pill('Queued')).toHaveCount(2);
  expect(await statuses('video')).toEqual({
    'long one.mp4': 'processing',
    'long two.mp4': 'queued',
  });
  await page.screenshot({ path: test.info().outputPath('video-turns-1-join-waits.png') });

  // Once that one video is done the join starts by itself, before the next video.
  await expect(page.getByTestId('slot-wait')).toHaveCount(0, { timeout: 3 * 60_000 });
  const convert = await statuses('video');
  expect(convert['long one.mp4']).toBe('done');
  expect(convert['long two.mp4']).not.toBe('done');
  expect(Object.values(await statuses('video-join'))).not.toContain('queued');

  await expect(pill('Joined')).toHaveCount(2, { timeout: 60_000 });
  await tab('Convert').click();
  await expect(pill('Done')).toHaveCount(2, { timeout: 3 * 60_000 });
  await page.screenshot({ path: test.info().outputPath('video-turns-2-both-done.png') });
});
