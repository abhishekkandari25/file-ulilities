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

// The Audio tool through the real window: what it says without the ffmpeg
// add-on, and what it does once the add-on is installed from the mirror file
// (`node scripts/build-addon-mirror.mjs --addon=ffmpeg`). Without that file
// the tests that need ffmpeg are skipped.

const run = promisify(execFile);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let folder: string;
let recording: string;
let mirrorFile: string | null = null;

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const notice = () => page.getByTestId('audio-addon-notice');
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
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-audio-'));
  folder = join(dir, 'Interviews 2026');
  await mkdir(folder);
  // Not a recording yet: without the add-on nothing reads it. Once ffmpeg is
  // installed, the same path is replaced by real sound made with it.
  recording = join(folder, 'first interview.wav');
  await writeFile(recording, 'stand-in until ffmpeg is installed');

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

test('without the add-on, the page says so and a file waits for it', async () => {
  await nav('Audio').click();
  await expect(page.getByText('Drop audio files, videos or folders here')).toBeVisible();
  await expect(notice()).toContainText('Audio runs on the ffmpeg add-on');

  const added = await page.evaluate((path) => window.api.queue.add('audio', [path]), recording);
  expect(added).toMatchObject({ added: 1, unsupported: 0 });
  await mainButton('Convert 1 file').click();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await expect(page.getByTestId('next-step')).toHaveText(
    '1 file needs the ffmpeg add-on. Install it on the Add-Ons page, then come back and try again.',
  );
  expect(existsSync(join(folder, 'output'))).toBe(false);
});

test('Open Add-Ons leads to ffmpeg, which installs from a file', async () => {
  await notice().getByRole('button', { name: 'Open Add-Ons' }).click();
  await expect(card()).toBeVisible();
  await expect(card()).toContainText('Needed by the Video and Audio tools.');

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
  await expect(card().getByText(/HDR video as H\.264 and MP3\./)).toBeVisible();
});

test('with the add-on, the waiting file becomes a cut M4A at an even loudness', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by the previous test');
  const { ffmpeg, ffprobe } = await installed();

  // The real recording, quiet and tagged, at the path waiting in the queue.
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
      // A gentle swell gives it a loudness range: a perfectly steady tone has
      // none, and ffmpeg 9 then evens it out as it plays, which the row says.
      'aevalsrc=0.006*sin(2*PI*440*t)*(1+0.5*sin(2*PI*0.5*t)):s=44100:d=6',
      '-metadata',
      'title=First Interview',
      '-metadata',
      'artist=Newsroom',
      '-f',
      'wav',
      recording,
    ],
    { windowsHide: true },
  );
  const before = await sha(recording);

  await nav('Audio').click();
  await expect(notice()).toHaveCount(0);
  await page.getByLabel('Output format').selectOption({ label: 'M4A (AAC)' });
  await page.getByLabel('Start every copy at').fill('1');
  await page.getByLabel('End every copy at').fill('0:05');
  await page.getByLabel('End every copy at').press('Enter');
  await page.getByRole('checkbox', { name: 'Even out loudness' }).check();
  await expect(pill('Needs add-on')).toHaveCount(1);
  await mainButton('Try 1 file again').click();

  await expect(pill('Converted')).toHaveCount(1, { timeout: 60_000 });
  await expect(
    page.getByText('M4A (AAC), 160 kbps. Loudness evened out to -16 LUFS.'),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('audio-done.png') });

  const out = join(folder, 'output');
  expect(await readdir(out)).toEqual(['first interview.m4a']);
  const { stdout } = await run(
    ffprobe,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      join(out, 'first interview.m4a'),
    ],
    { windowsHide: true },
  );
  const info = JSON.parse(stdout) as {
    format: { duration: string; tags?: Record<string, string> };
    streams: { codec_type: string; codec_name: string }[];
  };
  expect(info.streams.map((s) => [s.codec_type, s.codec_name])).toEqual([['audio', 'aac']]);
  expect(Number(info.format.duration)).toBeCloseTo(4, 0);
  expect(info.format.tags).toMatchObject({ title: 'First Interview', artist: 'Newsroom' });

  // Measured on the copy, independently of the tool.
  const measured = await run(
    ffmpeg,
    [
      '-hide_banner',
      '-nostats',
      '-i',
      join(out, 'first interview.m4a'),
      '-af',
      'ebur128=framelog=quiet',
      '-f',
      'null',
      '-',
    ],
    { windowsHide: true },
  );
  const integrated = Number(
    /I:\s+(-?[\d.]+) LUFS/.exec(measured.stderr.split('Summary:').at(-1) ?? '')?.[1],
  );
  expect(integrated).toBeGreaterThan(-17);
  expect(integrated).toBeLessThan(-15);
  // The original is left as it was.
  expect(await sha(recording)).toBe(before);
});

test('MP3 is greyed out for a copy of ffmpeg without its encoder, and the card says why', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by an earlier test');
  // A copy without LAME, as some builds are: the record of what it can do is
  // edited while the app is closed.
  await app.close();
  const stateFile = join(profile, 'addons', 'state.json');
  const state = JSON.parse(await readFile(stateFile, 'utf8')) as {
    ffmpeg: { features: string[] };
  };
  expect(state.ffmpeg.features).toContain('libmp3lame');
  state.ffmpeg.features = state.ffmpeg.features.filter((name) => name !== 'libmp3lame');
  await writeFile(stateFile, JSON.stringify(state));
  ({ app, page, profile } = await launchApp(dir));

  await nav('Audio').click();
  const format = page.getByLabel('Output format');
  await expect(format.locator('option', { hasText: 'MP3' })).toHaveText('MP3 (not in this ffmpeg)');
  await expect(format.locator('option', { hasText: 'MP3' })).toBeDisabled();
  await expect(format.locator('option', { hasText: 'WAV' })).toBeEnabled();
  await format.selectOption('wav');
  await expect(
    page.getByText('Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.'),
  ).toBeVisible();

  await nav('Add-Ons').click();
  await expect(card()).toContainText('MP3 (no libmp3lame).');
});
