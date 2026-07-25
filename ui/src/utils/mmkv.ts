import { createMMKV } from 'react-native-mmkv';
import type { StateStorage } from 'zustand/middleware';

/** Shared MMKV instance for app-level persisted state. */
export const storage = createMMKV({ id: 'baby' });

/** Zustand `persist` adapter wrapping MMKV (sync get/set/remove). */
export const zustandStorage: StateStorage = {
  setItem: (name, value) => {
    storage.set(name, value);
  },
  getItem: (name) => {
    const value = storage.getString(name);
    return value ?? null;
  },
  removeItem: (name) => {
    storage.remove(name);
  },
};
