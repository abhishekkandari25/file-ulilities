/**
 * Name of the folder under `resources/bin` that holds the command-line
 * engines for one platform, e.g. `win-x64` or `mac-arm64`. The names match
 * electron-builder's `${os}-${arch}` so packaging can copy the right folder;
 * `scripts/fetch-binaries.mjs` uses the same scheme.
 */
export function binFolderName(platform: string, arch: string): string {
  const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : platform;
  return `${os}-${arch}`;
}
