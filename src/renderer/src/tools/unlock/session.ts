import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { Job } from '@shared/jobs';
import { candidatePasswords, MAX_SECRETS } from '@shared/secrets';

/** Tells this window's runs apart from those of an earlier load of the page. */
const SESSION = Math.random().toString(36).slice(2, 8);

export interface LastRun {
  tag: string;
  /** The passwords that run started with. */
  passwords: string[];
}

export interface PasswordSession {
  /**
   * One entry per password box, exactly as typed. This lives in memory only:
   * the store is never persisted, and nothing here reaches the settings file.
   */
  boxes: string[];
  /** Passwords are shown as typed by default; mistakes are the usual problem. */
  show: boolean;
  /** Counts runs, to give each its own tag. */
  serial: number;
  lastRun: LastRun | null;

  setBox(index: number, value: string): void;
  /** Adds an empty box. Returns its index, or -1 at the limit. */
  addBox(): number;
  removeBox(index: number): void;
  /** Puts several passwords (a pasted list) into boxes, starting at `index`. */
  fill(index: number, values: string[]): void;
  setShow(show: boolean): void;
  /** Records what a run is starting with. */
  markRun(tag: string, passwords: string[]): void;
}

export type PasswordSessionStore = UseBoundStore<StoreApi<PasswordSession>>;

/**
 * The passwords one tool tries, in memory only. Each tool that takes passwords
 * has its own, so a password typed for one is never tried by another.
 */
export const createPasswordSession = (): PasswordSessionStore =>
  create<PasswordSession>((set, get) => ({
    boxes: [''],
    show: true,
    serial: 0,
    lastRun: null,

    setBox: (index, value) =>
      set((state) => ({ boxes: state.boxes.map((box, i) => (i === index ? value : box)) })),

    addBox: () => {
      const { boxes } = get();
      if (boxes.length >= MAX_SECRETS) return -1;
      set({ boxes: [...boxes, ''] });
      return boxes.length;
    },

    removeBox: (index) =>
      set((state) => {
        const boxes = state.boxes.filter((_, i) => i !== index);
        return { boxes: boxes.length > 0 ? boxes : [''] };
      }),

    fill: (index, values) =>
      set((state) => {
        const boxes = [...state.boxes];
        boxes.splice(index, 1, ...values);
        return { boxes: boxes.slice(0, MAX_SECRETS) };
      }),

    setShow: (show) => set({ show }),

    markRun: (tag, passwords) =>
      set((state) => ({ lastRun: { tag, passwords }, serial: state.serial + 1 })),
  }));

export const useUnlockSession = createPasswordSession();

/** The tag the next run will carry. */
export const runTagOf = (serial: number): string => `${SESSION}-${serial}`;

/** The passwords that would be tried now: what is typed, minus blanks and repeats. */
export const passwordsOf = (boxes: readonly string[]): string[] => candidatePasswords(boxes);

/**
 * Whether a row that stayed locked is worth another try: only when a password
 * is typed now that the row has not been tried with.
 */
export function worthRetrying(
  job: Job,
  passwords: readonly string[],
  lastRun: LastRun | null,
): boolean {
  if (job.code !== 'wrong-password' && job.code !== 'password-needed') return false;
  if (passwords.length === 0) return false;
  if (!lastRun || job.ranWith !== lastRun.tag) return true;
  return passwords.some((password) => !lastRun.passwords.includes(password));
}
