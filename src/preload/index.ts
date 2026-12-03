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
    start: (toolId, options, rules) => ipcRenderer.invoke(CH.batchStart, toolId, options, rules),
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
    add: (toolId, secret) => ipcRenderer.invoke(CH.secretsAdd, toolId, secret),
    count: (toolId) => ipcRenderer.invoke(CH.secretsCount, toolId),
    clear: (toolId) => ipcRenderer.invoke(CH.secretsClear, toolId),
  },

  settings: {
    get: () => ipcRenderer.invoke(CH.settingsGet),
    set: (patch) => ipcRenderer.invoke(CH.settingsSet, patch),
  },

  app: {
    info: () => ipcRenderer.invoke(CH.appInfo),
    openLink: (key) => ipcRenderer.invoke(CH.appOpenLink, key),
  },

  on: {
    jobsUpdate: (listener) => subscribe(CH.evJobsUpdate, listener),
    batchState: (listener) => subscribe(CH.evBatchState, listener),
  },
};

contextBridge.exposeInMainWorld('api', api);
