/**
 * What happened when one file was unlocked. Each engine (PDF, Office, ZIP)
 * returns this; one place turns it into what the queue shows.
 *
 * Nothing in here may ever contain a password, or any text copied from an
 * engine's output that could contain one.
 */
export type UnlockResult =
  /** An unprotected copy was written to the output path. */
  | { kind: 'unlocked'; withoutPassword: boolean }
  /** The file has no password. Nothing was written. */
  | { kind: 'not-protected' }
  /** `tried` passwords were attempted and none opened it (0 = none were supplied). */
  | { kind: 'wrong-password'; tried: number }
  /** Protected in a way this tool cannot remove. `reason` is shown to the user. */
  | { kind: 'unsupported'; reason: string }
  /** Damaged, or not the kind of file its name claims. `reason` is shown to the user. */
  | { kind: 'unreadable'; reason: string }
  /** The bundled engine this kind of file needs is not installed. */
  | { kind: 'engine-missing' };
