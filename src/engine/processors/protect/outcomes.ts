import type { Outcome } from '@shared/engine-protocol';

/** A file that already has a password is left as it is. */
export const ALREADY_PROTECTED: Outcome = {
  status: 'skipped',
  code: 'password-protected',
  detail:
    'Already has a password. To change it, remove it with Unlock first, then protect the copy.',
};

/**
 * Every copy is opened with the password before it is saved. One that does
 * not open would lock its owner out, so it is thrown away instead.
 */
export const NOT_VERIFIED: Outcome = {
  status: 'failed',
  code: 'error',
  detail: 'The protected copy did not open with the password, so it was not saved.',
};
