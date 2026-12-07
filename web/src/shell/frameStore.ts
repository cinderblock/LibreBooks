// The frames of the "Multiple Windows" desktop view: where each open window
// stands, and whether it is minimized or maximized. Presentation only; the
// window list itself (what's open, which is active, the z-order as most
// recently used) stays in the windows store. Keyed by window key, dropped when
// the window closes.

import { createContext, useContext, useSyncExternalStore } from 'react';
import { cascade, clampRect, defaultSize, placeNew, tileHorizontally, tileVertically, type Area, type Frame, type Rect } from '~/windows/frames';
import type { WindowDesc, WindowKind } from '~/windows/model';

export type Arrangement = 'cascade' | 'tile-vertical' | 'tile-horizontal';

const SIZE_KEY = (kind: WindowKind) => `librebooks.frameSize.${kind}`;

/** The size the user last gave a window of this kind on this device, if any. */
function rememberedSize(kind: WindowKind): { w: number; h: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SIZE_KEY(kind)) ?? 'null') as { w?: unknown; h?: unknown } | null;
    return v && typeof v.w === 'number' && typeof v.h === 'number' ? { w: v.w, h: v.h } : null;
  } catch {
    return null;
  }
}

export interface FrameStore {
  get(): Readonly<Record<string, Frame>>;
  subscribe(listener: () => void): () => void;
  /** The workspace's size, as last measured. */
  area(): Area;
  setArea(area: Area): void;
  /** Give new windows a frame and forget closed ones. `mru` is most recently used first. */
  sync(windows: readonly WindowDesc[], mru: readonly string[]): void;
  /** Move or resize a frame (kept reachable). `remember` keeps its size for its kind. */
  setRect(key: string, rect: Rect, remember?: WindowKind): void;
  setMinimized(key: string, minimized: boolean): void;
  toggleMaximized(key: string): void;
  /** The Window menu's Cascade / Tile: `keys` in the order to lay them out. */
  arrange(how: Arrangement, keys: readonly string[]): void;
}

export function createFrameStore(): FrameStore {
  let frames: Record<string, Frame> = {};
  let area: Area = { w: 0, h: 0 };
  const listeners = new Set<() => void>();
  const commit = (next: Record<string, Frame>) => {
    frames = next;
    for (const l of [...listeners]) l();
  };
  return {
    get: () => frames,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    area: () => area,
    setArea(a) {
      if (a.w === area.w && a.h === area.h) return;
      area = a;
      // A smaller workspace (the app window shrank) must not strand a frame out of reach.
      let changed = false;
      const next: Record<string, Frame> = {};
      for (const [k, f] of Object.entries(frames)) {
        const r = clampRect(f, a);
        changed ||= r.x !== f.x || r.y !== f.y;
        next[k] = { ...f, x: r.x, y: r.y };
      }
      if (changed) commit(next);
    },
    sync(windows, mru) {
      if (area.w === 0) return; // not measured yet: placed once it is
      const open = new Set(windows.map((w) => w.key));
      let next: Record<string, Frame> | null = null;
      for (const k of Object.keys(frames)) {
        if (!open.has(k)) {
          next ??= { ...frames };
          delete next[k];
        }
      }
      // New windows in the order they were opened, each a cascade step from the top-most frame before it.
      for (const w of windows) {
        if (frames[w.key]) continue;
        next ??= { ...frames };
        const placed = next;
        const topKey = mru.find((k) => k !== w.key && placed[k] && !placed[k]!.minimized);
        const rect = placeNew(rememberedSize(w.kind) ?? defaultSize(w.kind), topKey ? placed[topKey]! : null, area);
        next[w.key] = { ...rect, minimized: false, maximized: false };
      }
      if (next) commit(next);
    },
    setRect(key, rect, remember) {
      const f = frames[key];
      if (!f) return;
      const r = clampRect(rect, area);
      if (r.x === f.x && r.y === f.y && r.w === f.w && r.h === f.h && !f.maximized) return;
      if (remember) {
        try {
          localStorage.setItem(SIZE_KEY(remember), JSON.stringify({ w: r.w, h: r.h }));
        } catch {
          // Storage refused (private mode): the size just isn't remembered.
        }
      }
      commit({ ...frames, [key]: { ...f, ...r, maximized: false } });
    },
    setMinimized(key, minimized) {
      const f = frames[key];
      if (!f || f.minimized === minimized) return;
      commit({ ...frames, [key]: { ...f, minimized } });
    },
    toggleMaximized(key) {
      const f = frames[key];
      if (!f) return;
      commit({ ...frames, [key]: { ...f, maximized: !f.maximized, minimized: false } });
    },
    arrange(how, keys) {
      const shown = keys.filter((k) => frames[k] && !frames[k]!.minimized);
      const rects = how === 'cascade' ? cascade(shown.length, area) : how === 'tile-vertical' ? tileVertically(shown.length, area) : tileHorizontally(shown.length, area);
      const next = { ...frames };
      shown.forEach((k, i) => {
        next[k] = { ...next[k]!, ...rects[i]!, maximized: false };
      });
      commit(next);
    },
  };
}

export const FrameStoreContext = createContext<FrameStore | null>(null);

export function useFrameStore(): FrameStore {
  const s = useContext(FrameStoreContext);
  if (!s) throw new Error('useFrameStore outside the desktop shell');
  return s;
}

/** One window's frame (re-renders only when that frame changes). */
export function useFrame(key: string): Frame | undefined {
  const s = useFrameStore();
  return useSyncExternalStore(s.subscribe, () => s.get()[key]);
}

/** The keys of the minimized windows, for the workspace's minimized bar. */
export function useMinimizedKeys(): string {
  const s = useFrameStore();
  // A joined string, so an unrelated move doesn't count as a change.
  return useSyncExternalStore(s.subscribe, () =>
    Object.entries(s.get())
      .filter(([, f]) => f.minimized)
      .map(([k]) => k)
      .join('\n'),
  );
}
