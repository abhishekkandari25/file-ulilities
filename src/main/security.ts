import { app, type Session } from 'electron';
import type { DownloadGate } from './addons/net-gate';
import { isAllowedUrl, isDevServerUrl, parseUrl, type UrlPolicy } from './url-policy';

/**
 * Requests the app refused, kept as scheme + host only. Exposed on
 * `globalThis` so the end-to-end test can assert that nothing tried to
 * leave the machine.
 */
export const networkLog: { blocked: string[]; allowed: string[] } = { blocked: [], allowed: [] };
(globalThis as Record<string, unknown>).__FILE_UTILS_NETLOG__ = networkLog;

/**
 * Chromium talks to Google services by default (component updates, variations,
 * reliability reports…). Must run before the app is ready.
 */
export function applyCommandLineHardening(): void {
  const cli = app.commandLine;
  cli.appendSwitch('disable-background-networking');
  cli.appendSwitch('disable-component-update');
  cli.appendSwitch('disable-domain-reliability');
  cli.appendSwitch('disable-sync');
  cli.appendSwitch('disable-breakpad');
  cli.appendSwitch('disable-client-side-phishing-detection');
  cli.appendSwitch('no-pings');
  cli.appendSwitch(
    'disable-features',
    ['OptimizationHints', 'MediaRouter', 'Translate', 'AutofillServerCommunication'].join(','),
  );
}

export function hardenSession(session: Session, policy: UrlPolicy): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedUrl(details.url, policy);
    if (!allowed && networkLog.blocked.length < 200) networkLog.blocked.push(originOf(details.url));
    callback({ cancel: !allowed });
  });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setSpellCheckerEnabled(false);
  session.on('will-download', (event) => event.preventDefault());
}

const originOf = (rawUrl: string): string => {
  const url = parseUrl(rawUrl);
  return url ? `${url.protocol}//${url.host}` : 'invalid-url';
};

/**
 * The session add-on downloads run in. It is separate from the window's, has
 * no cookies or cache to carry anything between runs, and lets a request out
 * only while the gate is open (a download the user asked for is in progress)
 * and only to the mirror's own hosts. Each step of a redirect is a request
 * and is checked like any other.
 */
export function hardenDownloadSession(session: Session, gate: DownloadGate): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const allowed = gate.allows(details.url);
    const log = allowed ? networkLog.allowed : networkLog.blocked;
    if (log.length < 200) log.push(originOf(details.url));
    callback({ cancel: !allowed });
  });
  // Say who is asking, and nothing about the computer.
  session.setUserAgent(`FileUtilities/${app.getVersion()}`);
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.on('will-download', (event) => event.preventDefault());
}

/** No new windows, no webviews, no navigating away from the app's page. */
export function hardenWebContents(policy: UrlPolicy): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-navigate', (event, url) => {
      const target = parseUrl(url);
      const isDevReload = target !== null && isDevServerUrl(target, policy.devOrigin);
      if (!isDevReload) event.preventDefault();
    });
  });
}
