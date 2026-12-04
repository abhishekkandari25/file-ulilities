// No imports on purpose: the unit tests load this outside the renderer.

/** What Electron puts in front of the message of an error thrown in the main process. */
const REMOTE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

/**
 * What to say when starting a batch failed outright: the main process threw
 * instead of answering, or handing over the passwords did. In the words of
 * whatever threw, then what to do about it.
 */
export function startFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const reason = raw.replace(REMOTE_PREFIX, '').trim();
  const said = reason === '' ? '.' : `: ${reason}${/[.!?]$/.test(reason) ? '' : '.'}`;
  return `Could not start${said} Try again, or restart the app.`;
}
