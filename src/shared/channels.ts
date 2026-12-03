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

  secretsAdd: 'secrets:add',
  secretsCount: 'secrets:count',
  secretsClear: 'secrets:clear',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',

  appInfo: 'app:info',
  appOpenLink: 'app:open-link',

  evJobsUpdate: 'event:jobs-update',
  evBatchState: 'event:batch-state',
} as const;

/** External pages the app may hand to the system browser, by key only. */
export const LINK_KEYS = ['repository', 'releases', 'license'] as const;
export type LinkKey = (typeof LINK_KEYS)[number];
