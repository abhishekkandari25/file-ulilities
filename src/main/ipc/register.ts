import {
  app,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
} from 'electron';
import type { z } from 'zod';
import type { AppInfo } from '@shared/api';
import { CH, type LinkKey } from '@shared/channels';
import type { AddResult } from '@shared/jobs';
import type { Settings } from '@shared/settings';
import { getTool, type ToolId } from '@shared/tools';
import type { JobManager } from '../jobs/job-manager';
import type { SecretVault } from '../secrets';
import type { SettingsStore } from '../settings';
import { Args } from './schemas';

export interface IpcContext {
  jobs: JobManager;
  settings: SettingsStore;
  secrets: SecretVault;
  getWindow(): BrowserWindow | null;
  /** True only for the app's own page. */
  isAppPage(url: string): boolean;
  applySettings(settings: Settings): void;
}

// Fixed destinations; the renderer can only choose a key.
// TODO(rename): update when the repository is renamed to `file-utilities`.
const REPOSITORY = 'https://github.com/razorsharpshady/file-ulilities';
const LINKS: Record<LinkKey, string> = {
  repository: REPOSITORY,
  releases: `${REPOSITORY}/releases`,
  license: `${REPOSITORY}/blob/main/LICENSE`,
};

export function registerIpc(ctx: IpcContext): void {
  const assertTrusted = (event: IpcMainInvokeEvent): void => {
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
    const result = await dialog.showOpenDialog(win, {
      title: picking === 'folder' ? 'Add folder' : 'Add files',
      properties,
      filters:
        picking === 'files'
          ? [{ name: tool.title, extensions: tool.accepts.map((ext) => ext.slice(1)) }]
          : undefined,
    });
    if (result.canceled || result.filePaths.length === 0) return null;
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
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose output folder',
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
  handle(CH.batchStart, Args.batchStart, ([toolId, options, rules]) =>
    ctx.jobs.start(toolId, options, rules),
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

  // Session passwords: the window can add, count and clear, never read.
  handle(CH.secretsAdd, Args.secretAdd, ([toolId, secret]) => ctx.secrets.add(toolId, secret));
  handle(CH.secretsCount, Args.tool, ([toolId]) => ctx.secrets.count(toolId));
  handle(CH.secretsClear, Args.tool, ([toolId]) => ctx.secrets.clear(toolId));

  // Settings
  handle(CH.settingsGet, Args.none, () => ctx.settings.get());
  handle(CH.settingsSet, Args.settingsSet, async ([patch]) => {
    const next = await ctx.settings.update(patch);
    ctx.applySettings(next);
    return next;
  });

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
}
