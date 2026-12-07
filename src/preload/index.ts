import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { Api } from '@shared/api';
import { CH } from '@shared/channels';

// Sandboxed preload: imports nothing but `electron` and constants. All
// validation happens in the main process; this file only forwards calls.

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T): void => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const api: Api = {
  pathForFile: (file) => webUtils.getPathForFile(file),

  dialog: {
    addFiles: (toolId) => ipcRenderer.invoke(CH.dialogAddFiles, toolId),
    addFolder: (toolId) => ipcRenderer.invoke(CH.dialogAddFolder, toolId),
    pickOutputFolder: () => ipcRenderer.invoke(CH.dialogPickOutputFolder),
  },

  queue: {
    snapshot: () => ipcRenderer.invoke(CH.queueSnapshot),
    add: (toolId, paths) => ipcRenderer.invoke(CH.queueAdd, toolId, paths),
    remove: (toolId, ids) => ipcRenderer.invoke(CH.queueRemove, toolId, ids),
    retry: (toolId, ids) => ipcRenderer.invoke(CH.queueRetry, toolId, ids),
    retryFailed: (toolId) => ipcRenderer.invoke(CH.queueRetryFailed, toolId),
    clearCompleted: (toolId) => ipcRenderer.invoke(CH.queueClearCompleted, toolId),
    clearAll: (toolId) => ipcRenderer.invoke(CH.queueClearAll, toolId),
    moveTo: (toolId, id, index) => ipcRenderer.invoke(CH.queueMoveTo, toolId, id, index),
    sort: (toolId, mode) => ipcRenderer.invoke(CH.queueSort, toolId, mode),
  },

  batch: {
    start: (toolId, options, rules, runTag) =>
      ipcRenderer.invoke(CH.batchStart, toolId, options, rules, runTag),
    pause: (toolId) => ipcRenderer.invoke(CH.batchPause, toolId),
    resume: (toolId) => ipcRenderer.invoke(CH.batchResume, toolId),
    cancel: (toolId) => ipcRenderer.invoke(CH.batchCancel, toolId),
  },

  output: {
    reveal: (toolId, jobId) => ipcRenderer.invoke(CH.outputReveal, toolId, jobId),
    open: (toolId, jobId) => ipcRenderer.invoke(CH.outputOpen, toolId, jobId),
    revealResult: (toolId) => ipcRenderer.invoke(CH.outputRevealResult, toolId),
  },

  secrets: {
    set: (toolId, secrets) => ipcRenderer.invoke(CH.secretsSet, toolId, secrets),
    clear: (toolId) => ipcRenderer.invoke(CH.secretsClear, toolId),
  },

  addons: {
    list: () => ipcRenderer.invoke(CH.addonsList),
    download: (id) => ipcRenderer.invoke(CH.addonsDownload, id),
    cancel: (id) => ipcRenderer.invoke(CH.addonsCancel, id),
    importArchive: (id) => ipcRenderer.invoke(CH.addonsImport, id),
    useOwn: (id) => ipcRenderer.invoke(CH.addonsUseOwn, id),
    useFound: (id) => ipcRenderer.invoke(CH.addonsUseFound, id),
    remove: (id) => ipcRenderer.invoke(CH.addonsRemove, id),
    reveal: (id) => ipcRenderer.invoke(CH.addonsReveal, id),
    data: {
      list: () => ipcRenderer.invoke(CH.addonsDataList),
      download: (pack, item) => ipcRenderer.invoke(CH.addonsDataDownload, pack, item),
      cancel: (pack, item) => ipcRenderer.invoke(CH.addonsDataCancel, pack, item),
      importFiles: (pack) => ipcRenderer.invoke(CH.addonsDataImport, pack),
      remove: (pack, item) => ipcRenderer.invoke(CH.addonsDataRemove, pack, item),
    },
  },

  settings: {
    get: () => ipcRenderer.invoke(CH.settingsGet),
    set: (patch) => ipcRenderer.invoke(CH.settingsSet, patch),
    flush: (patch) => ipcRenderer.sendSync(CH.settingsFlush, patch) === true,
  },

  watermark: {
    preview: (options) => ipcRenderer.invoke(CH.watermarkPreview, options),
  },

  app: {
    info: () => ipcRenderer.invoke(CH.appInfo),
    openLink: (key) => ipcRenderer.invoke(CH.appOpenLink, key),
  },

  monitor: {
    watch: (level) => ipcRenderer.invoke(CH.monitorWatch, level),
  },

  on: {
    jobsUpdate: (listener) => subscribe(CH.evJobsUpdate, listener),
    batchState: (listener) => subscribe(CH.evBatchState, listener),
    addonState: (listener) => subscribe(CH.evAddonState, listener),
    dataItem: (listener) => subscribe(CH.evDataItem, listener),
    monitorSnapshot: (listener) => subscribe(CH.evMonitorSnapshot, listener),
  },
};

contextBridge.exposeInMainWorld('api', api);
