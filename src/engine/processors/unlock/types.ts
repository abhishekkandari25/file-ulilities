/**
 * What happened when one file was unlocked. Each engine (PDF, Office, ZIP,
 * 7z and RAR) returns this; one place turns it into what the queue shows.
 *
 * Nothing in here may ever contain a password, or any text copied from an
 * engine's output that could contain one.
 */
export type UnlockResult =
  /**
   * An unprotected copy was written to the output path. `editProtection` is
   * set when an Office file's "password to modify", sheet protection or the
   * like was found inside and taken out as well.
   */
  | { kind: 'unlocked'; withoutPassword: boolean; editProtection?: boolean }
  /**
   * The file opens without a password and holds nothing this tool removes.
   * Nothing was written. `editProtectionKept` marks an old-format Office file
   * that is protected against editing, which cannot be undone here.
   *
   * `converted` is the one case where something was written: a RAR archive
   * the user asked to have copied anyway, which can only be copied as a ZIP.
   */
  | { kind: 'not-protected'; editProtectionKept?: boolean; converted?: boolean }
  /** `tried` passwords were attempted and none opened it (0 = none were supplied). */
  | { kind: 'wrong-password'; tried: number }
  /** Protected in a way this tool cannot remove. `reason` is shown to the user. */
  | { kind: 'unsupported'; reason: string }
  /** Damaged, or not the kind of file its name claims. `reason` is shown to the user. */
  | { kind: 'unreadable'; reason: string }
  /** The bundled engine this kind of file needs is not installed. */
  | { kind: 'engine-missing' }
  /** The add-on this kind of file needs is not installed. */
  | { kind: 'addon-missing' };
