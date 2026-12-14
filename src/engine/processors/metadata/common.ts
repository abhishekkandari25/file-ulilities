import type { Outcome } from '@shared/engine-protocol';

export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const NOTHING_TO_REMOVE: Outcome = {
  status: 'skipped',
  code: 'nothing-to-do',
  detail: 'Has no metadata to remove.',
};
