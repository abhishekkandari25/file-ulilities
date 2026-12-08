import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { binFolderName } from '../src/shared/platform';
import { launchApp, projectRoot } from './launch';

// The Add-On Manager, through the real window.
//
// A small web server on this machine stands in for the mirror, so that the
// one part of the app that goes online can be watched doing it: what it asks
// for, what it sends, and what it does when the answer is wrong. The app
// accepts a stand-in only when run from source (never when packaged), and the
// fingerprints pinned in the app apply to it all the same.
//
// The tests that install the real ffmpeg need the mirror file, which
// `node scripts/build-addon-mirror.mjs` leaves in release-addons/. Without it
// they are skipped.

const packaged = Boolean(process.env.FILE_UTILS_E2E_EXECUTABLE);
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

interface Pinned {
  release: string;
  file: string;
  bytes: number;
  sha256: string;
}

let app: ElectronApplication;
let page: Page;
let dir: string;
let profile: string;
let server: Server;
let origin: string;
let pinned: Pinned | null = null;
let realFile: string | null = null;
/** What the stand-in mirror answers with. */
let answer: 'missing' | 'wrong' | 'real' | 'send-elsewhere' = 'missing';
/** The same server under another name: a different origin as far as the app is concerned. */
let elsewhere: string;
/** What a test had the app block on purpose since it last started. */
let blockedOnPurpose: string[] = [];
const requests: Array<{ url: string; headers: IncomingHttpHeaders }> = [];

const card = () => page.getByTestId('addon-ffmpeg');
const alertText = () => card().getByRole('alert');
/** The badge in the card's corner: Not installed, Working or Installed. */
const status = () => card().getByTestId('addon-status');
const networkLog = () =>
  app.evaluate(
    () =>
      (globalThis as unknown as { __FILE_UTILS_NETLOG__: { blocked: string[]; allowed: string[] } })
        .__FILE_UTILS_NETLOG__,
  );
/** Makes the native file picker return `path`, so the real button can be clicked. */
const answerPickerWith = (path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, path);
/** Folders of installed add-ons inside the app's profile. */
const installedFolders = async (): Promise<string[]> =>
  (await readdir(join(profile, 'addons')).catch(() => [] as string[])).filter((name) =>
    /^ffmpeg-[0-9a-f]{12}$/.test(name),
  );

async function start(): Promise<void> {
  ({ app, page, profile } = await launchApp(dir, { FILE_UTILS_ADDON_MIRROR: origin }));
  blockedOnPurpose = [];
  await page.getByRole('navigation').getByRole('button', { name: 'Add-Ons' }).click();
  await expect(card()).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-e2e-addons-'));

  const catalog = JSON.parse(
    await readFile(join(projectRoot, 'src', 'main', 'addons', 'catalog.json'), 'utf8'),
  ) as { ffmpeg: { release: string; targets: Record<string, Omit<Pinned, 'release'>> } };
  const target = catalog.ffmpeg.targets[binFolderName(process.platform, process.arch)];
  if (target) {
    pinned = { release: catalog.ffmpeg.release, ...target };
    const local = join(projectRoot, 'release-addons', pinned.release, pinned.file);
    if (existsSync(local)) realFile = local;
  }

  server = createServer((request, response) => {
    requests.push({ url: request.url ?? '', headers: request.headers });
    if (answer === 'missing') {
      response.writeHead(404).end('Not Found');
    } else if (answer === 'send-elsewhere' && !request.url?.startsWith('/elsewhere')) {
      response.writeHead(302, { location: `${elsewhere}/elsewhere/file.zip` }).end();
    } else if (answer === 'wrong' || !realFile) {
      response.writeHead(200, { 'content-type': 'application/zip' }).end('not the file at all');
    } else {
      response.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': String(pinned!.bytes),
      });
      createReadStream(realFile).pipe(response);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  elsewhere = `http://localhost:${port}`;

  await start();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

test('says what it is, where it comes from and its fingerprint, and fetches nothing', async () => {
  await expect(status()).toHaveText('Not installed');
  await expect(card()).toContainText('ffmpeg and ffprobe');
  await expect(card()).toContainText('GPL version 3 or later');
  await expect(card().getByRole('button', { name: 'Import from a file…' })).toBeVisible();
  await expect(card().getByRole('button', { name: 'Use my own copy…' })).toBeVisible();
  test.skip(!pinned, 'no download is pinned for this system');
  await expect(card()).toContainText(pinned!.sha256);
  await expect(card().getByRole('button', { name: /Download and install/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('addons-1-not-installed.png') });

  // Looking is free: nothing has been asked of anyone.
  expect(requests).toEqual([]);
  expect(await networkLog()).toEqual({ blocked: [], allowed: [] });
});

test('a download that is not there is reported, and nothing changes', async () => {
  test.skip(packaged || !pinned, 'needs the stand-in mirror, which packaged builds ignore');
  answer = 'missing';
  await card()
    .getByRole('button', { name: /Download and install/ })
    .click();
  await expect(alertText()).toHaveText(
    `The download is not available right now (${new URL(origin).host} answered 404). You can import the file instead.`,
  );
  await expect(status()).toHaveText('Not installed');

  // It asked for exactly the pinned file, and said nothing about the computer.
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe(`/${pinned!.release}/${pinned!.file}`);
  expect(requests[0]!.headers['user-agent']).toMatch(/^FileUtilities\/[\d.]+$/);
  expect(requests[0]!.headers.cookie).toBeUndefined();
  expect(requests[0]!.headers.referer).toBeUndefined();
});

test('a download that is not the pinned file is thrown away', async () => {
  test.skip(packaged || !pinned, 'needs the stand-in mirror, which packaged builds ignore');
  answer = 'wrong';
  await card()
    .getByRole('button', { name: /Download and install/ })
    .click();
  await expect(alertText()).toHaveText(
    'The downloaded file is not the one this app expects, so it was thrown away. Nothing was installed.',
  );
  await expect(status()).toHaveText('Not installed');
  await page.screenshot({ path: test.info().outputPath('addons-2-refused.png') });
  expect(await installedFolders()).toEqual([]);
  expect(await readdir(join(profile, 'addons', 'tmp')).catch(() => [])).toEqual([]);
});

test('a download that is redirected to another host is stopped at the gate', async () => {
  test.skip(packaged || !pinned, 'needs the stand-in mirror, which packaged builds ignore');
  answer = 'send-elsewhere';
  requests.length = 0;
  await card()
    .getByRole('button', { name: /Download and install/ })
    .click();
  await expect(alertText()).toHaveText(
    `Could not reach ${new URL(origin).host}. Check the connection. You can import the file instead.`,
  );
  await expect(status()).toHaveText('Not installed');

  // The mirror was asked; the place it pointed to never was.
  expect(requests.map((request) => request.url)).toEqual([`/${pinned!.release}/${pinned!.file}`]);
  blockedOnPurpose.push(elsewhere);
  expect((await networkLog()).blocked).toEqual(blockedOnPurpose);
  expect(await installedFolders()).toEqual([]);
});

test('a program that is not ffmpeg is not accepted as one', async () => {
  // Two real programs with the right names: copies of the bundled PDF engine.
  const qpdfBin = join(
    projectRoot,
    'resources',
    'bin',
    binFolderName(process.platform, process.arch),
    'qpdf',
    'bin',
  );
  const fake = join(dir, 'not-ffmpeg');
  await mkdir(fake);
  for (const name of await readdir(qpdfBin)) {
    await copyFile(join(qpdfBin, name), join(fake, name));
  }
  await copyFile(join(qpdfBin, exe('qpdf')), join(fake, exe('ffmpeg')));

  await answerPickerWith(join(fake, exe('ffmpeg')));
  await card().getByRole('button', { name: 'Use my own copy…' }).click();
  await expect(alertText()).toHaveText(
    'ffprobe was not found next to it. ffmpeg and ffprobe are needed, in the same folder.',
  );

  await copyFile(join(qpdfBin, exe('qpdf')), join(fake, exe('ffprobe')));
  await card().getByRole('button', { name: 'Use my own copy…' }).click();
  await expect(alertText()).toHaveText(
    `${exe('ffmpeg')} did not answer the way ffmpeg does. Nothing was changed.`,
  );
  await expect(status()).toHaveText('Not installed');
});

test('the real ffmpeg installs from a file, and is recognised as the pinned one', async () => {
  test.skip(!realFile, 'run scripts/build-addon-mirror.mjs to get the mirror file');
  await answerPickerWith(realFile!);
  await card().getByRole('button', { name: 'Import from a file…' }).click();
  await expect(status()).toHaveText('Installed', { timeout: 120_000 });
  await expect(card()).toContainText(/ffmpeg n?\d+\.\d+/);
  await expect(card()).toContainText(
    'Imported from a file. Its fingerprint matched the one this app expects.',
  );
  await page.screenshot({ path: test.info().outputPath('addons-3-imported.png') });
  expect(await installedFolders()).toHaveLength(1);

  await card().getByRole('button', { name: 'Remove' }).click();
  await expect(status()).toHaveText('Not installed');
  expect(await installedFolders()).toEqual([]);
});

test('the real ffmpeg downloads, is checked, and is switched on', async () => {
  test.skip(packaged || !realFile, 'needs the stand-in mirror and the mirror file');
  answer = 'real';
  requests.length = 0;
  await card()
    .getByRole('button', { name: /Download and install/ })
    .click();
  await expect(card().getByRole('status')).toBeVisible();
  await expect(status()).toHaveText('Installed', { timeout: 180_000 });
  await expect(card()).toContainText(
    'Downloaded by this app. Its fingerprint matched the one this app expects.',
  );
  await page.screenshot({ path: test.info().outputPath('addons-4-downloaded.png') });

  expect(requests.map((request) => request.url)).toEqual([`/${pinned!.release}/${pinned!.file}`]);
  const [folder] = await installedFolders();
  expect(existsSync(join(profile, 'addons', folder!, 'bin', exe('ffmpeg')))).toBe(true);
  expect(existsSync(join(profile, 'addons', folder!, 'bin', exe('ffprobe')))).toBe(true);
  // The archive itself is not kept.
  expect(await readdir(join(profile, 'addons', 'tmp')).catch(() => [])).toEqual([]);
});

test('it is still installed after a restart', async () => {
  test.skip(packaged || !realFile, 'needs the install from the previous test');
  await app.close();
  await start();
  await expect(status()).toHaveText('Installed');
  await expect(card()).toContainText('Downloaded by this app.');
});

test('the only address ever contacted was the mirror, and only for downloads', async () => {
  // Since the app last started (it is restarted along the way when the real
  // ffmpeg is there to install), the window's own session has tried to reach
  // nothing but what a test sent it to on purpose.
  const log = await networkLog();
  expect(log.blocked).toEqual(blockedOnPurpose);
  for (const contacted of log.allowed) expect(contacted).toBe(origin);
});
