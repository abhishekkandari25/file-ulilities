/**
 * Limits for session passwords. The Unlock tool removes a password the user
 * knows; it is not a guessing tool, so the list is deliberately short.
 */
export const MAX_SECRETS = 20;
export const MAX_SECRET_LENGTH = 1024;

/**
 * The passwords to try for one file, in order: exactly what the user typed.
 * Nothing is guessed or varied. Only two things are tidied: a line break
 * picked up by a paste (it can never be part of a password) and repeats.
 * A stray space is the user's to fix; the password box points it out.
 */
export function candidatePasswords(secrets: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const secret of secrets) {
    const candidate = secret.replace(/[\r\n]+/g, '');
    if (candidate === '' || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}
