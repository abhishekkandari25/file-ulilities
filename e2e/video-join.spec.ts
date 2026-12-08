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

// The Join tab of the Video page through the real window: what it says
// without the ffmpeg add-on, and how it joins clips once the add-on is there.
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
let mirrorFile: string | null = null;

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name });
const tab = (name: string) => page.getByRole('tab', { name, exact: true });
const pill = (word: string) => page.getByText(word, { exact: true });
const mainButton = (name: string) =>
  page.locator('footer').getByRole('button', { name, exact: true });
const notice = () => page.getByTestId('video-addon-notice');
const card = () => page.getByTestId('addon-ffmpeg');
const add = (paths: string[]) =>
  page.evaluate((list) => window.api.queue.add('video-join', list), paths);

/** The programs of the add-on the app installed into its profile. */
async function installed(): Promise<{ ffmpeg: string; ffprobe: string }> {
  const [home] = (await readdir(join(profile, 'addons'))).filter((name) =>
    /^ffmpeg-[0-9a-f]{12}$/.test(name),
  );
  const bin = join(profile, 'addons', home!, 'bin');
  return { ffmpeg: join(bin, exe('ffmpeg')), ffprobe: join(bin, exe('ffprobe')) };
}

/** A 2 s H.264 and AAC clip of ffmpeg's test pattern. */
async function makeClip(ffmpeg: string, path: string, size: string, extra: string[] = []) {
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
      `testsrc2=duration=2:size=${size}:rate=25`,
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
      ...extra,
      path,
    ],
    { windowsHide: true },
  );
}

async function probe(ffprobe: string, path: string) {
  const { stdout } = await run(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
    { windowsHide: true },
  );
  return JSON.parse(stdout) as {
    format: { format_name: string; duration: string; tags?: Record<string, string> };
    streams: { codec_type: string; codec_name: string; width?: number; height?: number }[];
  };
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-video-join-'));
  folder = join(dir, 'Holiday 2026');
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

test('without the add-on, the Join tab says what it needs and does not start', async () => {
  await nav('Video').click();
  await expect(tab('Convert')).toHaveAttribute('aria-selected', 'true');
  await tab('Join').click();
  await expect(tab('Join')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Drop videos or folders here')).toBeVisible();
  await expect(notice()).toContainText('Clips can be added now and joined once it is there.');
  await expect(mainButton('Join')).toBeDisabled();

  // Stand-ins: nothing reads them without the add-on.
  const a = join(dir, 'a.mp4');
  const b = join(dir, 'b.mp4');
  await writeFile(a, 'stand-in');
  await writeFile(b, 'stand-in');
  expect(await add([a, b])).toMatchObject({ added: 2, unsupported: 0 });
  await expect(page.getByRole('columnheader', { name: 'Order' })).toBeVisible();
  await expect(mainButton('Join 2 clips')).toBeDisabled();
  await expect(page.locator('footer')).toContainText(
    'Joining needs the ffmpeg add-on. Install it on the Add-Ons page.',
  );
  await page.screenshot({ path: test.info().outputPath('video-join-1-needs-add-on.png') });
  await page.evaluate(() => window.api.queue.clearAll('video-join'));
});

test('ffmpeg installs from a file', async () => {
  await notice().getByRole('button', { name: 'Open Add-Ons' }).click();
  await expect(card()).toBeVisible();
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
});

test('matching clips are joined without re-encoding, and lose their location', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by the previous test');
  const { ffmpeg, ffprobe } = await installed();
  const one = join(folder, 'one.mp4');
  const two = join(folder, "Tom's two.mp4");
  await makeClip(ffmpeg, one, '320x240', ['-metadata', 'location=+40.7128-074.0060/']);
  await makeClip(ffmpeg, two, '320x240');
  const before = [await sha(one), await sha(two)];

  await nav('Video').click();
  await tab('Join').click();
  await expect(notice()).toHaveCount(0);

  // One clip is not enough, and the bar says what is missing.
  await add([one]);
  await expect(mainButton('Join')).toBeDisabled();
  await expect(page.locator('footer')).toContainText('Add at least one more clip to join.');

  await add([two]);
  await mainButton('Join 2 clips').click();
  await expect(pill('Joined')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByTestId('result-detail')).toHaveText('Joined without re-encoding.');
  await expect(page.locator('footer')).toContainText('joined.mp4');
  await page.screenshot({ path: test.info().outputPath('video-join-2-copied.png') });

  const out = join(folder, 'output');
  expect(await readdir(out)).toEqual(['joined.mp4']);
  const info = await probe(ffprobe, join(out, 'joined.mp4'));
  expect(info.format.format_name).toContain('mp4');
  expect(info.streams.map((s) => [s.codec_type, s.codec_name, s.width, s.height])).toEqual([
    ['video', 'h264', 320, 240],
    ['audio', 'aac', undefined, undefined],
  ]);
  expect(Number(info.format.duration)).toBeCloseTo(4, 0);
  expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);
  // The originals are left as they were.
  expect([await sha(one), await sha(two)]).toEqual(before);
});

test('a clip of another size, moved to the top, makes them re-encode into its frame', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by an earlier test');
  const { ffmpeg, ffprobe } = await installed();
  const wide = join(folder, 'wide.mp4');
  await makeClip(ffmpeg, wide, '640x360');

  await add([wide]);
  // Up twice, waiting for each move to show before the next.
  const rows = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Move up' }) });
  const row = rows.filter({ hasText: 'wide.mp4' });
  await expect(rows.nth(2)).toContainText('wide.mp4');
  await row.getByRole('button', { name: 'Move up' }).click();
  await expect(rows.nth(1)).toContainText('wide.mp4');
  await row.getByRole('button', { name: 'Move up' }).click();
  await expect(rows.nth(0)).toContainText('wide.mp4');
  await expect(row.getByRole('button', { name: 'Move up' })).toBeDisabled();
  await page.getByLabel('Joined video format').selectOption({ label: 'MKV · H.264' });
  await expect(page.getByText('.mkv', { exact: true })).toBeVisible();

  await mainButton('Join 3 clips').click();
  await expect(pill('Joined')).toHaveCount(3, { timeout: 60_000 });
  await expect(page.getByTestId('result-detail')).toHaveText(
    'Re-encoded, because the clips differ in size.',
  );
  await expect(page.getByText('Fitted to the first clip’s frame, with black bars.')).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('video-join-3-re-encoded.png') });

  const out = join(folder, 'output');
  expect((await readdir(out)).sort()).toEqual(['joined.mkv', 'joined.mp4']);
  const info = await probe(ffprobe, join(out, 'joined.mkv'));
  expect(info.format.format_name).toContain('matroska');
  // The first clip in the list sets the frame.
  expect(info.streams.map((s) => [s.codec_type, s.codec_name, s.width, s.height])).toEqual([
    ['video', 'h264', 640, 360],
    ['audio', 'aac', undefined, undefined],
  ]);
  expect(Number(info.format.duration)).toBeCloseTo(6, 0);
});

test('formats a copy of ffmpeg cannot write are greyed out on the Join tab too', async () => {
  test.skip(!mirrorFile, 'needs the add-on installed by an earlier test');
  // A copy without the AV1 encoder, as a minimal build would be: the record
  // of what it can do is edited while the app is closed.
  await app.close();
  const stateFile = join(profile, 'addons', 'state.json');
  const state = JSON.parse(await readFile(stateFile, 'utf8')) as {
    ffmpeg: { features: string[] };
  };
  state.ffmpeg.features = state.ffmpeg.features.filter((name) => name !== 'libsvtav1');
  await writeFile(stateFile, JSON.stringify(state));
  ({ app, page, profile } = await launchApp(dir));

  await nav('Video').click();
  await tab('Join').click();
  const format = page.getByLabel('Joined video format');
  await expect(format.locator('option', { hasText: 'MKV · AV1' })).toHaveText(
    'MKV · AV1 (not in this ffmpeg)',
  );
  await expect(format.locator('option', { hasText: 'MKV · AV1' })).toBeDisabled();
  await expect(format.locator('option', { hasText: 'MOV · H.265' })).toBeEnabled();
  await expect(
    page.getByText('Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.'),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('video-join-4-greyed-out.png') });
});
