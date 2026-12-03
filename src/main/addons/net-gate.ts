// The one way out of the app, kept free of Electron imports so that its rules
// can be unit-tested.
//
// Everything else the app does is local, and every other request is refused
// by the main session (see `security.ts`). Add-on downloads run in a session
// of their own whose every request, including each step of a redirect, has
// to pass this gate.

/** Where GitHub serves release files from: the page host, then its storage hosts. */
const HOSTS = ['github.com'];
const HOST_SUFFIXES = ['.githubusercontent.com'];

/**
 * True for an address a pinned download may be fetched from.
 * `extraOrigin` is a stand-in mirror for development and tests only.
 */
export function isMirrorUrl(rawUrl: string, extraOrigin: string | null = null): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (extraOrigin !== null && url.origin === extraOrigin) return true;
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  if (url.port !== '' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return HOSTS.includes(host) || HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Shut unless a download the user asked for is in progress. Even then only
 * the mirror's own hosts pass.
 */
export class DownloadGate {
  private inProgress = 0;

  constructor(private readonly extraOrigin: string | null = null) {}

  /** Opens the gate for one download. Call the returned function when it has ended. */
  enter(): () => void {
    this.inProgress += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.inProgress -= 1;
    };
  }

  get isOpen(): boolean {
    return this.inProgress > 0;
  }

  allows(rawUrl: string): boolean {
    return this.isOpen && isMirrorUrl(rawUrl, this.extraOrigin);
  }
}
