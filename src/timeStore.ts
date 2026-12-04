import { useSyncExternalStore } from "react";

// Playback time lives outside React state so the 60fps clock doesn't re-render the whole editor.
let t = 0;
const subs = new Set<() => void>();

export const timeStore = {
  get: () => t,
  set(v: number) {
    if (v === t) return;
    t = v;
    subs.forEach((s) => s());
  },
  subscribe(cb: () => void) {
    subs.add(cb);
    return () => subs.delete(cb);
  },
};

export function useTime() {
  return useSyncExternalStore(timeStore.subscribe, timeStore.get);
}
