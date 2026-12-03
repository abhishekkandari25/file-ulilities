/**
 * Limits for session passwords. The Unlock tool removes a password the user
 * knows; it is not a guessing tool, so the list is deliberately short.
 */
export const MAX_SECRETS = 20;
export const MAX_SECRET_LENGTH = 1024;

export type AddSecretResult =
  | { ok: true; count: number }
  | { ok: false; count: number; reason: 'empty' | 'duplicate' | 'full' | 'too-long' };

/**
 * The passwords to try for one file, in order. A password pasted with a stray
 * space or line break around it is the most common reason a correct password
 * "does not work", so each one is also tried without its surrounding
 * whitespace. Passwords are never altered in any other way.
 */
export function candidatePasswords(secrets: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const secret of secrets) {
    for (const candidate of [secret, secret.trim()]) {
      if (candidate === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
  }
  return out;
}
