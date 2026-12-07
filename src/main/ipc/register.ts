import {
  app,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
} from 'electron';
import type { z } from 'zod';
import type { AddonId, AddonResult } from '@shared/addons';
import type { AppInfo } from '@shared/api';
import { CH, type LinkKey } from '@shared/channels';
import type { AddResult } from '@shared/jobs';
import type { MonitorLevel } from '@shared/monitor';
import type { Settings } from '@shared/settings';
import { getTool, type ToolId } from '@shared/tools';
import { watermarkPreview } from '../../engine/processors/watermark/preview';
import { ADDONS, CATALOG, fileNameOf } from '../addons/definitions';
import type { AddonManager } from '../addons/manager';
import { DATA_CATALOG, DATA_PACKS, type DataPackManager } from '../addons/data-packs';
import { folderToRemember, pickerStart } from '../files/picker-folder';
import type { JobManager } from '../jobs/job-manager';
import { REPOSITORY } from '../project';
import type { SecretVault } from '../secrets';
import type { SettingsStore } from '../settings';
import { Args } from './schemas';

export interface IpcContext {
  jobs: JobManager;
  settings: SettingsStore;
  secrets: SecretVault;
  addons: AddonManager;
  /** Data add-ons, such as the languages text can be read in. */
  dataPacks?: DataPackManager;
  /** The resource monitor (see `monitor/resource-monitor.ts`). */
  monitor: { setLevel(level: MonitorLevel): void };
  getWindow(): BrowserWindow | null;
  /** True only for the app's own page. */
  isAppPage(url: string): boolean;
  applySettings(settings: Settings): void;
}

/** The release on this project's own repository that holds an add-on's files. */
const addonFiles = (id: AddonId): string =>
  `${REPOSITORY}/releases/tag/${CATALOG[id]?.release ?? ''}`;

// Fixed destinations; the renderer can only choose a key.
const LINKS: Record<LinkKey, string> = {
  repository: REPOSITORY,
  releases: `${REPOSITORY}/releases`,
  license: `${REPOSITORY}/blob/main/LICENSE`,
  ffmpegFiles: addonFiles('ffmpeg'),
  ffmpegLicence: 'https://ffmpeg.org/legal.html',
  '7zipFiles': addonFiles('7zip'),
  '7zipLicence': 'https://www.7-zip.org/license.txt',
  // Never shown: LibreOffice has no download here, so no files of ours.
  libreofficeFiles: 'https://www.libreoffice.org/download/source-code/',
  libreofficeLicence: 'https://www.libreoffice.org/about-us/licenses/',
  tessdataFiles: `${REPOSITORY}/releases/tag/${DATA_CATALOG.tessdata?.release ?? ''}`,
  tessdataLicence: 'https://github.com/tesseract-ocr/tessdata_fast/blob/main/LICENSE',
};

const BACKED_OUT: AddonResult = { ok: false, cancelled: true };

export function registerIpc(ctx: IpcContext): void {
  const assertTrusted = (event: IpcMainInvokeEvent | IpcMainEvent): void => {
    const win = ctx.getWindow();
    const frame = event.senderFrame;
    const trusted =
      win !== null &&
      frame !== null &&
      event.sender === win.webContents &&
      frame === win.webContents.mainFrame &&
      ctx.isAppPage(frame.url);
    if (!trusted) throw new Error('Rejected an IPC call from an untrusted sender.');
  };

  /** Registers a handler whose arguments are origin-checked and schema-parsed first. */
  const handle = <S extends z.ZodType<unknown[]>>(
    channel: string,
    schema: S,
    handler: (args: z.infer<S>) => unknown,
  ): void => {
    ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
      assertTrusted(event);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new Error(`Invalid arguments for ${channel}.`);
      return handler(parsed.data);
    });
  };

  const skipDirNames = (): string[] => [ctx.settings.get().outputRules.subfolderName];

  const pickAndAdd = async (
    toolId: ToolId,
    properties: OpenDialogOptions['properties'],
  ): Promise<AddResult | null> => {
    const win = ctx.getWindow();
    if (!win) return null;
    const tool = getTool(toolId);
    const picking = properties?.includes('openDirectory') ? 'folder' : 'files';
    const start = await pickerStart(ctx.settings.get().lastFolder);
    const result = await dialog.showOpenDialog(win, {
      title: picking === 'folder' ? 'Add folder' : 'Add files',
      ...(start ? { defaultPath: start } : {}),
      properties,
      filters:
        // A tool that takes any file shows every file.
        picking === 'files' && tool.accepts !== 'any'
          ? [{ name: tool.title, extensions: tool.accepts.map((ext) => ext.slice(1)) }]
          : undefined,
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    // Both pickers open where this one ended, in this session and the next.
    const lastFolder = folderToRemember(result.filePaths);
    if (lastFolder !== ctx.settings.get().lastFolder) void ctx.settings.update({ lastFolder });
    return ctx.jobs.addInputs(toolId, result.filePaths, skipDirNames());
  };

  // Dialogs
  handle(CH.dialogAddFiles, Args.tool, ([toolId]) =>
    pickAndAdd(toolId, ['openFile', 'multiSelections']),
  );
  handle(CH.dialogAddFolder, Args.tool, ([toolId]) =>
    pickAndAdd(toolId, ['openDirectory', 'multiSelections']),
  );
  handle(CH.dialogPickOutputFolder, Args.none, async () => {
    const win = ctx.getWindow();
    if (!win) return null;
    // The output folder already chosen, else where files were last added from.
    const { outputRules, lastFolder } = ctx.settings.get();
    const start = (await pickerStart(outputRules.folder)) ?? (await pickerStart(lastFolder));
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose output folder',
      ...(start ? { defaultPath: start } : {}),
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // Queue
  handle(CH.queueSnapshot, Args.none, () => ctx.jobs.snapshot());
  handle(CH.queueAdd, Args.queueAdd, ([toolId, paths]) =>
    ctx.jobs.addInputs(toolId, paths, skipDirNames()),
  );
  handle(CH.queueRemove, Args.ids, ([toolId, ids]) => ctx.jobs.remove(toolId, ids));
  handle(CH.queueRetry, Args.ids, ([toolId, ids]) => ctx.jobs.retry(toolId, ids));
  handle(CH.queueRetryFailed, Args.tool, ([toolId]) => ctx.jobs.retryFailed(toolId));
  handle(CH.queueClearCompleted, Args.tool, ([toolId]) => ctx.jobs.clearCompleted(toolId));
  handle(CH.queueClearAll, Args.tool, ([toolId]) => ctx.jobs.clearAll(toolId));
  handle(CH.queueMoveTo, Args.moveTo, ([toolId, id, index]) => ctx.jobs.moveTo(toolId, id, index));
  handle(CH.queueSort, Args.sort, ([toolId, mode]) => ctx.jobs.sort(toolId, mode));

  // Batch
  handle(CH.batchStart, Args.batchStart, ([toolId, options, rules, runTag]) =>
    ctx.jobs.start(toolId, options, rules, runTag),
  );
  handle(CH.batchPause, Args.tool, ([toolId]) => ctx.jobs.pause(toolId));
  handle(CH.batchResume, Args.tool, ([toolId]) => ctx.jobs.resume(toolId));
  handle(CH.batchCancel, Args.tool, ([toolId]) => ctx.jobs.cancel(toolId));

  // Outputs: looked up by job id, so only files this app wrote can be opened.
  handle(CH.outputReveal, Args.job, ([toolId, jobId]) => {
    const path = ctx.jobs.outputPathOf(toolId, jobId);
    if (!path) return false;
    shell.showItemInFolder(path);
    return true;
  });
  handle(CH.outputOpen, Args.job, async ([toolId, jobId]) => {
    const path = ctx.jobs.outputPathOf(toolId, jobId);
    if (!path) return false;
    return (await shell.openPath(path)) === '';
  });
  handle(CH.outputRevealResult, Args.tool, ([toolId]) => {
    const path = ctx.jobs.resultPathOf(toolId);
    if (!path) return false;
    shell.showItemInFolder(path);
    return true;
  });

  // Session passwords: kept in memory here for the workers, never saved.
  handle(CH.secretsSet, Args.secretsSet, ([toolId, secrets]) => ctx.secrets.set(toolId, secrets));
  handle(CH.secretsClear, Args.tool, ([toolId]) => ctx.secrets.clear(toolId));

  // Add-ons. The window names an add-on and nothing else: which address is
  // fetched, which file is unpacked and which program is run are all decided
  // here, from the app's own catalogue and from pickers the user answers.
  const pickFor = async (
    options: OpenDialogOptions,
    then: (path: string) => Promise<AddonResult>,
  ): Promise<AddonResult> => {
    const win = ctx.getWindow();
    if (!win) return BACKED_OUT;
    const result = await dialog.showOpenDialog(win, {
      ...options,
      // On a Mac, /opt/homebrew/bin/ffmpeg is a link into a versioned folder
      // that the next `brew upgrade` deletes: the link is what is kept.
      properties: ['openFile', 'noResolveAliases'],
    });
    const path = result.filePaths[0];
    return result.canceled || !path ? BACKED_OUT : then(path);
  };
  handle(CH.addonsList, Args.none, () => ctx.addons.list());
  handle(CH.addonsDownload, Args.addon, ([id]) => ctx.addons.download(id));
  handle(CH.addonsCancel, Args.addon, ([id]) => ctx.addons.cancel(id));
  handle(CH.addonsImport, Args.addon, ([id]) =>
    pickFor(
      {
        title: `Import ${ADDONS[id].title}`,
        filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
      },
      (path) => ctx.addons.importArchive(id, path),
    ),
  );
  handle(CH.addonsUseOwn, Args.addon, ([id]) => {
    const main = ADDONS[id].programs[0]!;
    const start = ctx.addons.pickerStartOf(id);
    return pickFor(
      {
        title: `Choose ${fileNameOf(main, process.platform)}`,
        ...(start ? { defaultPath: start } : {}),
        // On Windows a program has an extension to filter by; elsewhere it has none.
        filters:
          process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : undefined,
      },
      (path) => ctx.addons.useOwn(id, path),
    );
  });
  handle(CH.addonsUseFound, Args.addon, ([id]) => ctx.addons.useFound(id));
  handle(CH.addonsRemove, Args.addon, ([id]) => ctx.addons.remove(id));
  handle(CH.addonsReveal, Args.addon, ([id]) => {
    const path = ctx.addons.revealPathOf(id);
    if (!path) return false;
    shell.showItemInFolder(path);
    return true;
  });

  // Data add-ons. As above, the window names a pack and an item's code; the
  // address comes from the catalogue, and files from a picker the user answers.
  const dataPacks = ctx.dataPacks;
  if (dataPacks) {
    handle(CH.addonsDataList, Args.none, () => dataPacks.list());
    handle(CH.addonsDataDownload, Args.dataItem, ([pack, item]) => dataPacks.download(pack, item));
    handle(CH.addonsDataCancel, Args.dataItem, ([pack, item]) => dataPacks.cancel(pack, item));
    handle(CH.addonsDataRemove, Args.dataItem, ([pack, item]) => dataPacks.remove(pack, item));
    handle(CH.addonsDataImport, Args.dataPack, async ([pack]) => {
      const win = ctx.getWindow();
      if (!win) return BACKED_OUT;
      const definition = DATA_PACKS[pack];
      const result = await dialog.showOpenDialog(win, {
        title: `Import ${definition.title.toLowerCase()}`,
        filters: [{ name: definition.title, extensions: [definition.extension.slice(1)] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled || result.filePaths.length === 0) return BACKED_OUT;
      return dataPacks.importFiles(pack, result.filePaths);
    });
  }

  // Settings
  handle(CH.settingsGet, Args.none, () => ctx.settings.get());
  handle(CH.settingsSet, Args.settingsSet, async ([patch]) => {
    const next = await ctx.settings.update(patch);
    ctx.applySettings(next);
    return next;
  });
  // The window sends its last changes this way as it closes. The answer only
  // says they were taken: the file is written afterwards, and quitting waits
  // for it (see `SettingsStore.saving`).
  ipcMain.on(CH.settingsFlush, (event, ...raw: unknown[]) => {
    try {
      assertTrusted(event);
      const parsed = Args.settingsSet.safeParse(raw);
      if (!parsed.success) throw new Error(`Invalid arguments for ${CH.settingsFlush}.`);
      // The new settings are in memory at once; the write follows.
      void ctx.settings.update(parsed.data[0]);
      ctx.applySettings(ctx.settings.get());
      event.returnValue = true;
    } catch {
      // A synchronous call must always be answered, or the window hangs.
      event.returnValue = false;
    }
  });

  // Watermark: drawn by the same code as on the files, on sample pages.
  handle(CH.watermarkPreview, Args.watermarkPreview, ([options]) => watermarkPreview(options));

  // App
  handle(CH.appInfo, Args.none, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    versions: {
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node,
    },
  }));
  // Hands a fixed URL to the system browser on an explicit click. The app
  // itself still makes no request.
  handle(CH.appOpenLink, Args.openLink, ([key]) => shell.openExternal(LINKS[key]));

  // Resource monitor: the window says how closely it is watching, and that is
  // all it can say. Which processes are measured is decided here.
  handle(CH.monitorWatch, Args.monitorWatch, ([level]) => ctx.monitor.setLevel(level));
}
