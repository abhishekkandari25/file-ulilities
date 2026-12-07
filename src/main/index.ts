import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { delimiter, join } from 'node:path';
import { app, BrowserWindow, dialog, Menu, nativeTheme, session } from 'electron';
import { ADDON_IDS } from '@shared/addons';
import { CH } from '@shared/channels';
import { binFolderName } from '@shared/platform';
import type { Settings } from '@shared/settings';
import engineHostPath from '../engine/host?modulePath';
import { exec } from '../engine/lib/exec';
import { DATA_CATALOG, DATA_PACKS, DataPackManager } from './addons/data-packs';
import { ADDONS, targetFor } from './addons/definitions';
import { AddonManager } from './addons/manager';
import { DownloadGate } from './addons/net-gate';
import { expandInputs } from './files/expand-inputs';
import { registerIpc } from './ipc/register';
import { JobManager, type Activity } from './jobs/job-manager';
import { WorkerPool } from './jobs/worker-pool';
import { createAppResourceMonitor, type AppResourceMonitor } from './monitor/electron';
import { SecretVault } from './secrets';
import { ADDON_MIRROR } from './project';
import {
  applyCommandLineHardening,
  hardenDownloadSession,
  hardenSession,
  hardenWebContents,
} from './security';
import { SettingsStore } from './settings';
import { isAppPageUrl, type UrlPolicy } from './url-policy';

const isDev = !app.isPackaged;
const devOrigin = isDev ? (process.env.ELECTRON_RENDERER_URL ?? null) : null;
const rendererDir = join(__dirname, '../renderer');
const policy: UrlPolicy = { rendererDir, devOrigin, allowDevtools: isDev };

applyCommandLineHardening();
hardenWebContents(policy);

// Command-line engines shipped with the app (see scripts/fetch-binaries.mjs).
const binDir = app.isPackaged
  ? join(process.resourcesPath, 'bin')
  : join(app.getAppPath(), 'resources', 'bin', binFolderName(process.platform, process.arch));
// Data files shipped with the app: the English text-recognition data.
const tessdataDir = app.isPackaged
  ? join(process.resourcesPath, 'tessdata')
  : join(app.getAppPath(), 'resources', 'tessdata');

let mainWindow: BrowserWindow | null = null;
let jobs: JobManager | null = null;
let addons: AddonManager | null = null;
let dataPacks: DataPackManager | null = null;
let monitor: AppResourceMonitor | null = null;
let settingsStore: SettingsStore | null = null;
let quitting = false;
// Passwords for this session: memory only, gone when the app closes.
const secrets = new SecretVault();
let wasActive = false;

/** Mirrors overall progress on the taskbar or dock, and nudges when a batch ends unattended. */
function showActivity(activity: Activity): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (activity.active) {
    // A sliver straight away, so that a slow first file still shows something happened.
    const fraction = activity.total > 0 ? activity.finished / activity.total : 0;
    win.setProgressBar(Math.max(0.02, Math.min(1, fraction)));
  } else {
    win.setProgressBar(-1);
    if (wasActive && !win.isFocused()) win.flashFrame(true);
  }
  wasActive = activity.active;
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 940,
    minHeight: 600,
    show: false,
    title: 'File Utilities',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111214' : '#f6f6f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: isDev,
    },
  });
  mainWindow = win;
  // Readings are taken only while this window can be seen.
  monitor?.attach(win);
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    // On macOS the app outlives its window; the passwords must not.
    secrets.clearAll();
  });
  if (devOrigin) void win.loadURL(devOrigin);
  else void win.loadFile(join(rendererDir, 'index.html'));
}

function buildMenu(): void {
  if (process.platform === 'darwin') {
    // macOS needs an Edit menu for copy/paste shortcuts to work in text fields.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    );
  } else if (!isDev) {
    Menu.setApplicationMenu(null);
  }
}

function applySettings(settings: Settings): void {
  nativeTheme.themeSource = settings.theme;
}

function send(channel: string, payload: unknown): void {
  const win = mainWindow;
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    hardenSession(session.defaultSession, policy);

    const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
    settingsStore = settings;
    applySettings(await settings.load());

    const cores = availableParallelism();
    const poolSize = Math.max(1, Math.min(4, cores - 1));
    const pool = new WorkerPool({
      modulePath: engineHostPath,
      size: poolSize,
      threadsPerWorker: Math.max(1, Math.floor(cores / poolSize)),
      binDir,
    });
    monitor = createAppResourceMonitor({
      pool,
      platform: process.platform,
      send: (snapshot) => send(CH.evMonitorSnapshot, snapshot),
    });

    jobs = new JobManager({
      runner: pool,
      expand: (paths, accepts, skipDirNames) => expandInputs(paths, accepts, { skipDirNames }),
      exists: existsSync,
      isDirectory: (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false,
      // A half-written output is a file, except for an archive being unlocked
      // through an add-on, whose half-done work is a folder of unpacked files.
      removeFile: (path) => rm(path, { force: true, recursive: true, maxRetries: 3 }),
      onJobs: (update) => send(CH.evJobsUpdate, update),
      onBatch: (state) => send(CH.evBatchState, state),
      newId: randomUUID,
      platform: process.platform,
      secretsFor: (toolId) => secrets.list(toolId),
      programsOf: (id) => addons?.programsOf(id) ?? null,
      dataOf: (pack) => dataPacks?.filesOf(pack) ?? null,
      onActivity: showActivity,
    });

    // Add-ons. In development and tests only, a stand-in mirror can be named;
    // a packaged app ignores it. The pinned fingerprints apply either way.
    const standIn = isDev ? (process.env.FILE_UTILS_ADDON_MIRROR ?? null) : null;
    const gate = new DownloadGate(standIn ? new URL(standIn).origin : null);
    const downloads = session.fromPartition('addon-downloads', { cache: false });
    hardenDownloadSession(downloads, gate);
    addons = new AddonManager({
      root: join(app.getPath('userData'), 'addons'),
      platform: process.platform,
      definitions: ADDONS,
      targets: Object.fromEntries(
        ADDON_IDS.map((id) => [
          id,
          targetFor(id, process.platform, process.arch, standIn ?? ADDON_MIRROR),
        ]),
      ),
      fetch: (url, signal) =>
        downloads.fetch(url, { signal, credentials: 'omit', cache: 'no-store' }),
      openGate: () => gate.enter(),
      run: exec,
      searchDirs: [
        ...(process.env.PATH ?? '').split(delimiter),
        // 7-Zip's own installer for Windows does not put it on the PATH.
        ...(process.platform === 'win32' && process.env.ProgramFiles
          ? [join(process.env.ProgramFiles, '7-Zip')]
          : []),
      ],
      onChange: (state) => send(CH.evAddonState, state),
      confirmUnverified: async (title) => {
        const options = {
          type: 'warning' as const,
          buttons: ['Cancel', 'Install anyway'],
          defaultId: 0,
          cancelId: 0,
          message: 'This is not the file this app expects',
          detail: `It does not match the fingerprint this app has for ${title}. It may simply be a different version, but it could also have been tampered with. Install it only if you trust where it came from.`,
        };
        const win = mainWindow;
        const answer = win
          ? await dialog.showMessageBox(win, options)
          : await dialog.showMessageBox(options);
        return answer.response === 1;
      },
    });
    await addons.init();

    // Data add-ons come from the same mirror, through the same gate and session.
    const bundledEnglish = join(tessdataDir, 'eng.traineddata');
    dataPacks = new DataPackManager({
      root: join(app.getPath('userData'), 'addons', 'data'),
      definitions: DATA_PACKS,
      catalog: DATA_CATALOG,
      mirror: standIn ?? ADDON_MIRROR,
      bundled: { tessdata: existsSync(bundledEnglish) ? { eng: bundledEnglish } : {} },
      fetch: (url, signal) =>
        downloads.fetch(url, { signal, credentials: 'omit', cache: 'no-store' }),
      openGate: () => gate.enter(),
      onChange: (update) => send(CH.evDataItem, update),
      confirmUnverified: async (fileNames) => {
        const one = fileNames.length === 1;
        const options = {
          type: 'warning' as const,
          buttons: ['Cancel', 'Install anyway'],
          defaultId: 0,
          cancelId: 0,
          message: one
            ? 'This is not the file this app expects'
            : 'These are not the files this app expects',
          detail: `${fileNames.join(', ')} ${one ? 'does' : 'do'} not match the fingerprints this app has. ${one ? 'It' : 'They'} may simply be a different version, but could also have been tampered with. Install ${one ? 'it' : 'them'} only if you trust where ${one ? 'it' : 'they'} came from.`,
        };
        const win = mainWindow;
        const answer = win
          ? await dialog.showMessageBox(win, options)
          : await dialog.showMessageBox(options);
        return answer.response === 1;
      },
    });
    await dataPacks.init();
    // What each add-on can do, asked out of the way of the window opening.
    void addons.refreshFeatures();

    registerIpc({
      jobs,
      settings,
      secrets,
      addons,
      dataPacks,
      monitor: monitor.monitor,
      getWindow: () => mainWindow,
      isAppPage: (url) => isAppPageUrl(url, policy),
      applySettings,
    });

    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Stop workers and delete half-written outputs before the process exits.
  app.on('before-quit', (event) => {
    if (quitting || !jobs) return;
    event.preventDefault();
    quitting = true;
    void Promise.allSettled([
      jobs.shutdown(),
      addons?.shutdown(),
      dataPacks?.shutdown(),
      settingsStore?.whenSaved(),
    ]).finally(() => app.quit());
  });

  // The window sends its last settings as it closes, which is after
  // `before-quit`; they are written before the process exits.
  app.on('will-quit', (event) => {
    if (!settingsStore?.saving) return;
    event.preventDefault();
    void settingsStore.whenSaved().finally(() => app.quit());
  });
}
