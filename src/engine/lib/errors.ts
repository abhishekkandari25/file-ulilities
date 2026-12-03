import type { Outcome } from '@shared/engine-protocol';

export class AbortError extends Error {
  constructor() {
    super('Aborted');
    this.name = 'AbortError';
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AbortError();
}

/** Turns anything thrown by a processor into a failure the queue can show. */
export function toFailure(error: unknown): Extract<Outcome, { status: 'failed' }> {
  const message = error instanceof Error ? error.message : String(error);
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;

  switch (errno) {
    case 'ENOENT':
      return { status: 'failed', code: 'read-error', detail: 'The file no longer exists.' };
    case 'EACCES':
    case 'EPERM':
    case 'EBUSY':
      return {
        status: 'failed',
        code: 'write-error',
        detail: 'Permission denied, or the file is in use by another program.',
      };
    case 'ENOSPC':
      return { status: 'failed', code: 'write-error', detail: 'The disk is full.' };
  }

  if (/unsupported image format|bad seek|not a known file format/i.test(message)) {
    return {
      status: 'failed',
      code: 'unsupported',
      detail: 'Not a supported image, or the file is damaged.',
    };
  }
  if (/pixel limit/i.test(message)) {
    return { status: 'failed', code: 'unsupported', detail: 'The image is too large to process.' };
  }

  const firstLine = message.split('\n', 1)[0]!.trim().slice(0, 200);
  return { status: 'failed', code: 'error', detail: firstLine || 'Processing failed.' };
}
