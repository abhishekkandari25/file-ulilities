import { create } from 'zustand';

interface ProtectSession {
  /**
   * The new password and its second typing, exactly as typed. This lives in
   * memory only: the store is never persisted, and nothing here reaches the
   * settings file.
   */
  password: string;
  confirm: string;
  /**
   * Hidden by default: typing it twice is what catches a slip, and a password
   * being set, unlike one being tried, may be read over a shoulder.
   */
  show: boolean;

  setPassword(value: string): void;
  setConfirm(value: string): void;
  setShow(show: boolean): void;
}

export const useProtectSession = create<ProtectSession>((set) => ({
  password: '',
  confirm: '',
  show: false,

  setPassword: (password) => set({ password }),
  setConfirm: (confirm) => set({ confirm }),
  setShow: (show) => set({ show }),
}));
