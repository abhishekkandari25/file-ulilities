import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { binFolderName } from '../src/shared/platform';
import { launchApp, projectRoot } from './launch';

// The Video tool through the real window: what it says without the ffmpeg
// add-on, and what it does once the add-on is there.
//
// Installing the real ffmpeg needs the mirror file, which
// `node scripts/build-addon-mirror.mjs --addon=ffmpeg` leaves in release-addons/.
// Without it those tests are skipped.

const run = promisify(execFile);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let folder: string;
let clip: string;
let mirrorFile: string | null = null;

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const notice = () => page.getByTestId('video-addon-notice');
const card = () => page.getByTestId('addon-ffmpeg');

/** The programs of the add-on the app installed into its profile. */
async function installed(): Promise<{ ffmpeg: string; ffprobe: string }> {
  const [home] = (await readdir(join(profile, 'addons'))).filter((name) =>
    /^ffmpeg-[0-9a-f]{12}$/.test(name),
  );
  const bin = join(profile, 'addons', home!, 'bin');
  return { ffmpeg: join(bin, exe('ffmpeg')), ffprobe: join(bin, exe('ffprobe')) };
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-video-'));
  folder = join(dir, 'Holiday 2026');
  await mkdir(folder);
  // Not a video yet: without the add-on nothing reads it. Once ffmpeg is
  // installed, the same path is replaced by a real clip made with it.
  clip = join(folder, 'beach clip.mov');
  await writeFile(clip, 'stand-in until ffmpeg is installed');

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

test('without the add-on, the page says so and a video waits for it', async () => {
  await nav('Video').click();
  await expect(page.getByText('Drop videos or folders here')).toBeVisible();
  await expect(
    page.getByText('MP4, MOV, MKV, WebM, AVI, WMV, MTS, MPEG, 3GP and FLV.'),
  ).toBeVisible();
  await expect(notice()).toContainText('Video runs on the ffmpeg add-on');

  const added = await page.evaluate((path) => window.api.queue.add('video', [path]), clip);
  expect(added).toMatchObject({ added: 1, unsupported: 0 });
  await mainButton('Convert 1 video').click();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await expect(page.getByTestId('next-step')).toHaveText(
    '1 video needs the ffmpeg add-on. Install it on the Add-Ons page, then come back and try again.',
  );
  await page.screenshot({ path: test.info().outputPath('video-1-needs-add-on.png') });
  expect(existsSync(join(folder, 'output'))).toBe(false);
});

test('Open Add-Ons leads to ffmpeg, which installs from a file', async () => {
  await notice().getByRole('button', { name: 'Open Add-Ons' }).click();
  await expect(card()).toBeVisible();
  await expect(card()).toContainText('Needed by the Video and Audio tools.');
  await expect(card().getByTestId('addon-status')).toHaveText('Not installed');

  test.skip(
    !mirrorFile,
    'run scripts/build-addon-mirror.mjs --addon=ffmpeg to get the mirror file',
  );
  test.setTimeout(5 * 60_000);
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, mirrorFile!);
  await card().getByRole('button', { name: 'Import from a file…' }).click();
  await expect(card().getByTestId('addon-status')).toHaveText('Installed', { timeout: 4 * 60_000 });
  await expect(card()).toContainText(
    'Imported from a file. Its fingerprint matched the one this app expects.',
  );
  // Asked at install what it can do: the pinned build does everything.
  await expect(
    card().getByText('H.264, H.265, AV1, VP9, AAC sound, Opus sound, HDR video as H.264 and MP3.'),
  ).toBeVisible();
  await expect(card().getByText('Cannot', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('video-2-installed.png') });
});

test('with the add-on, the waiting video is cropped to 9:16 and loses its location', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by the previous test');
  const { ffmpeg, ffprobe } = await installed();

  // The real clip, at the path that has been waiting in the queue.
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
      'testsrc2=duration=2:size=1280x720:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-metadata',
      'location=+40.7128-074.0060/',
      '-f',
      'mov',
      clip,
    ],
    { windowsHide: true },
  );
  const before = await sha(clip);

  await nav('Video').click();
  await expect(notice()).toHaveCount(0);
  await page.getByLabel('Preset').selectOption({ label: 'Vertical 9:16' });
  await expect(page.getByLabel('Crop to aspect ratio')).toHaveValue('9:16');
  await expect(pill('Needs add-on')).toHaveCount(1);
  await mainButton('Try 1 video again').click();

  await expect(pill('Done')).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText('H.264, 404×720.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('video-3-done.png') });

  const out = join(folder, 'output');
  expect(await readdir(out)).toEqual(['beach clip.mp4']);
  const { stdout } = await run(
    ffprobe,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      join(out, 'beach clip.mp4'),
    ],
    { windowsHide: true },
  );
  const info = JSON.parse(stdout) as {
    format: { format_name: string; tags?: Record<string, string> };
    streams: { codec_type: string; codec_name: string; width?: number; height?: number }[];
  };
  expect(info.format.format_name).toContain('mp4');
  expect(info.streams.map((s) => [s.codec_type, s.codec_name, s.width, s.height])).toEqual([
    ['video', 'h264', 404, 720],
    ['audio', 'aac', undefined, undefined],
  ]);
  expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);
  // The original is left as it was.
  expect(await sha(clip)).toBe(before);
});

test('formats a copy of ffmpeg cannot write are greyed out, and the card says why', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by an earlier test');
  // A copy without the AV1 encoder, as a minimal build would be: the record
  // of what it can do is edited while the app is closed.
  await app.close();
  const stateFile = join(profile, 'addons', 'state.json');
  const state = JSON.parse(await readFile(stateFile, 'utf8')) as {
    ffmpeg: { features: string[] };
  };
  expect(state.ffmpeg.features).toContain('libsvtav1');
  state.ffmpeg.features = state.ffmpeg.features.filter((name) => name !== 'libsvtav1');
  await writeFile(stateFile, JSON.stringify(state));
  ({ app, page, profile } = await launchApp(dir));

  await nav('Video').click();
  const format = page.getByLabel('Output format');
  await expect(format.locator('option', { hasText: 'MP4 · AV1' })).toHaveText(
    'MP4 · AV1 (not in this ffmpeg)',
  );
  await expect(format.locator('option', { hasText: 'MP4 · AV1' })).toBeDisabled();
  await expect(format.locator('option', { hasText: 'WebM · AV1' })).toBeDisabled();
  await expect(format.locator('option', { hasText: 'MP4 · H.265' })).toBeEnabled();
  await expect(
    page.getByLabel('Preset').locator('option', { hasText: 'AV1 for websites' }),
  ).toBeDisabled();
  await expect(
    page.getByText('Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.'),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('video-4-greyed-out.png') });

  await nav('Add-Ons').click();
  await expect(card()).toContainText('AV1 (no libsvtav1).');
  await expect(card()).toContainText('The Video and Audio tools grey these out.');
});
