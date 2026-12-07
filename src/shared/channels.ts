/**
 * IPC channel names. This file must stay free of runtime imports: it is
 * bundled into the sandboxed preload script.
 */
export const CH = {
  dialogAddFiles: 'dialog:add-files',
  dialogAddFolder: 'dialog:add-folder',
  dialogPickOutputFolder: 'dialog:pick-output-folder',

  queueSnapshot: 'queue:snapshot',
  queueAdd: 'queue:add',
  queueRemove: 'queue:remove',
  queueRetry: 'queue:retry',
  queueRetryFailed: 'queue:retry-failed',
  queueClearCompleted: 'queue:clear-completed',
  queueClearAll: 'queue:clear-all',
  queueMoveTo: 'queue:move-to',
  queueSort: 'queue:sort',

  batchStart: 'batch:start',
  batchPause: 'batch:pause',
  batchResume: 'batch:resume',
  batchCancel: 'batch:cancel',

  outputReveal: 'output:reveal',
  outputOpen: 'output:open',
  outputRevealResult: 'output:reveal-result',

  secretsSet: 'secrets:set',
  secretsClear: 'secrets:clear',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  /** Synchronous, for the last changes as the window closes. */
  settingsFlush: 'settings:flush',

  watermarkPreview: 'watermark:preview',

  addonsList: 'addons:list',
  addonsDownload: 'addons:download',
  addonsCancel: 'addons:cancel',
  addonsImport: 'addons:import',
  addonsUseOwn: 'addons:use-own',
  addonsUseFound: 'addons:use-found',
  addonsRemove: 'addons:remove',
  addonsReveal: 'addons:reveal',
  addonsDataList: 'addons:data-list',
  addonsDataDownload: 'addons:data-download',
  addonsDataCancel: 'addons:data-cancel',
  addonsDataImport: 'addons:data-import',
  addonsDataRemove: 'addons:data-remove',

  appInfo: 'app:info',
  appOpenLink: 'app:open-link',

  monitorWatch: 'monitor:watch',

  evJobsUpdate: 'event:jobs-update',
  evBatchState: 'event:batch-state',
  evAddonState: 'event:addon-state',
  evDataItem: 'event:data-item',
  evMonitorSnapshot: 'event:monitor-snapshot',
} as const;

/** External pages the app may hand to the system browser, by key only. */
export const LINK_KEYS = [
  'repository',
  'releases',
  'license',
  // Two per add-on, named `<add-on id>Files` and `<add-on id>Licence`: the
  // release that holds its files and says where their source is, and its
  // licence in its authors' own words.
  'ffmpegFiles',
  'ffmpegLicence',
  '7zipFiles',
  '7zipLicence',
  'libreofficeFiles',
  'libreofficeLicence',
  'tessdataFiles',
  'tessdataLicence',
] as const;
export type LinkKey = (typeof LINK_KEYS)[number];
