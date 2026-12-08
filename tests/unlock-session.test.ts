import { beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@shared/jobs';
import { MAX_SECRETS } from '@shared/secrets';
import {
  passwordsOf,
  runTagOf,
  useUnlockSession,
  worthRetrying,
} from '../src/renderer/src/tools/unlock/session';

// The Unlock page's memory-only state: the password boxes, and the rule that
// decides whether a file that stayed locked is worth another try.

const job = (patch: Partial<Job>): Job => ({
  id: 'j1',
  toolId: 'unlock',
  inputPath: '/in/a.pdf',
  name: 'a.pdf',
  relDir: '',
  inputBytes: 10,
  status: 'failed',
  progress: 1,
  code: 'wrong-password',
  ...patch,
});

beforeEach(() => {
  useUnlockSession.setState({ boxes: [''], show: true, serial: 0, lastRun: null });
});

describe('password boxes', () => {
  it('starts with one empty box, shown as typed', () => {
    const { boxes, show } = useUnlockSession.getState();
    expect(boxes).toEqual(['']);
    expect(show).toBe(true);
  });

  it('keeps what is typed exactly, spaces included', () => {
    useUnlockSession.getState().setBox(0, '  pass word  ');
    expect(useUnlockSession.getState().boxes).toEqual(['  pass word  ']);
    // Tried as typed: a space is the user's to fix, never trimmed behind their back.
    expect(passwordsOf(useUnlockSession.getState().boxes)).toEqual(['  pass word  ']);
  });

  it('leaves blanks and repeats out of what is tried', () => {
    expect(passwordsOf(['one', '', 'two', 'one'])).toEqual(['one', 'two']);
  });

  it('stops adding boxes at the limit', () => {
    const { addBox } = useUnlockSession.getState();
    for (let i = 1; i < MAX_SECRETS; i += 1) expect(addBox()).toBe(i);
    expect(addBox()).toBe(-1);
    expect(useUnlockSession.getState().boxes).toHaveLength(MAX_SECRETS);
  });

  it('never ends up with no box at all', () => {
    useUnlockSession.getState().setBox(0, 'only');
    useUnlockSession.getState().removeBox(0);
    expect(useUnlockSession.getState().boxes).toEqual(['']);
  });

  it('spreads a pasted list over boxes, without passing the limit', () => {
    const state = useUnlockSession.getState();
    state.setBox(0, 'first');
    state.addBox();
    state.fill(1, ['second', 'third', 'fourth']);
    expect(useUnlockSession.getState().boxes).toEqual(['first', 'second', 'third', 'fourth']);

    const many = Array.from({ length: 40 }, (_, i) => `p${i}`);
    useUnlockSession.getState().fill(0, many);
    expect(useUnlockSession.getState().boxes).toHaveLength(MAX_SECRETS);
  });

  it('gives every run its own tag', () => {
    const first = runTagOf(useUnlockSession.getState().serial);
    useUnlockSession.getState().markRun(first, ['a']);
    const second = runTagOf(useUnlockSession.getState().serial);
    expect(second).not.toBe(first);
    expect(useUnlockSession.getState().lastRun).toEqual({ tag: first, passwords: ['a'] });
  });
});

describe('worth another try?', () => {
  const lastRun = { tag: 'run-1', passwords: ['alpha'] };

  it('not when nothing new has been typed since the file was tried', () => {
    expect(worthRetrying(job({ ranWith: 'run-1' }), ['alpha'], lastRun)).toBe(false);
  });

  it('yes once a password is typed that it has not been tried with', () => {
    expect(worthRetrying(job({ ranWith: 'run-1' }), ['alpha', 'beta'], lastRun)).toBe(true);
    // Changing the only password counts as well.
    expect(worthRetrying(job({ ranWith: 'run-1' }), ['alpha2'], lastRun)).toBe(true);
  });

  it('not when a password was only removed', () => {
    const two = { tag: 'run-1', passwords: ['alpha', 'beta'] };
    expect(worthRetrying(job({ ranWith: 'run-1' }), ['alpha'], two)).toBe(false);
  });

  it('never with no password typed', () => {
    expect(worthRetrying(job({ code: 'password-needed', ranWith: 'run-1' }), [], lastRun)).toBe(
      false,
    );
    expect(worthRetrying(job({ code: 'password-needed' }), [], null)).toBe(false);
  });

  it('yes for a file that asked for a password before any was typed', () => {
    const none = { tag: 'run-1', passwords: [] };
    expect(worthRetrying(job({ code: 'password-needed', ranWith: 'run-1' }), ['alpha'], none)).toBe(
      true,
    );
  });

  it('yes when the file was last tried in some earlier run', () => {
    expect(worthRetrying(job({ ranWith: 'run-0' }), ['alpha'], lastRun)).toBe(true);
    expect(worthRetrying(job({ ranWith: 'run-0' }), ['alpha'], null)).toBe(true);
  });

  it('only for files that stayed locked', () => {
    for (const code of ['unsupported', 'read-error', 'not-protected'] as const) {
      expect(worthRetrying(job({ code, ranWith: 'run-0' }), ['alpha'], lastRun)).toBe(false);
    }
    expect(worthRetrying(job({ status: 'done', code: 'ok' }), ['alpha'], null)).toBe(false);
  });
});
