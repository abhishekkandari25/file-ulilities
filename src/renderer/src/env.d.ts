import type { Api } from '@shared/api';

declare global {
  interface Window {
    /** The only bridge to the main process; defined in src/preload/index.ts. */
    api: Api;
  }
}

export {};
