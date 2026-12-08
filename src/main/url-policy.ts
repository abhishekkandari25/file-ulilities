import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pure URL rules, kept free of Electron imports so they can be unit-tested.

export interface UrlPolicy {
  /** Directory holding the built renderer (index.html and assets). */
  rendererDir: string;
  /** Vite dev server origin in development, null in production. */
  devOrigin: string | null;
  allowDevtools: boolean;
}

export function parseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isInsideRendererDir(url: URL, rendererDir: string): boolean {
  let filePath: string;
  try {
    filePath = fileURLToPath(url);
  } catch {
    return false;
  }
  const root = resolve(rendererDir) + sep;
  const target = resolve(filePath);
  return process.platform === 'win32'
    ? target.toLowerCase().startsWith(root.toLowerCase())
    : target.startsWith(root);
}

export function isDevServerUrl(url: URL, devOrigin: string | null): boolean {
  if (!devOrigin) return false;
  const dev = parseUrl(devOrigin);
  return dev !== null && url.host === dev.host;
}

/** Default-deny: only the app's own files (and the dev server in development) load. */
export function isAllowedUrl(rawUrl: string, policy: UrlPolicy): boolean {
  const url = parseUrl(rawUrl);
  if (!url) return false;
  switch (url.protocol) {
    case 'file:':
      return isInsideRendererDir(url, policy.rendererDir);
    case 'data:':
    case 'blob:':
      return true;
    case 'devtools:':
      return policy.allowDevtools;
    case 'http:':
    case 'ws:':
      return isDevServerUrl(url, policy.devOrigin);
    default:
      return false;
  }
}

/** True only for the app's own page: the one origin allowed to call IPC. */
export function isAppPageUrl(rawUrl: string, policy: UrlPolicy): boolean {
  const url = parseUrl(rawUrl);
  if (!url) return false;
  if (url.protocol === 'file:') return isInsideRendererDir(url, policy.rendererDir);
  if (url.protocol === 'http:') return isDevServerUrl(url, policy.devOrigin);
  return false;
}
