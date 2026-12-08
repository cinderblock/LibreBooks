// What each window would show in the preview pane: the row selected in it (a
// transaction, an account, a name, an item), as QBD's centers show the
// selected name beside the list. A window that can preview registers itself
// (even with nothing selected yet); the pane shows beside the active window
// only when that window has registered. Keyed by window key.

import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { useWindow } from '~/windows/WindowsProvider';

export type PreviewSubject = { kind: 'txn' | 'account' | 'name' | 'item'; id: string };

export interface PreviewStore {
  /** A window's subject: `null` when it previews but nothing is selected, `undefined` when it doesn't preview. */
  get(key: string): PreviewSubject | null | undefined;
  set(key: string, subject: PreviewSubject | null): void;
  remove(key: string): void;
  subscribe(listener: () => void): () => void;
}

export function createPreviewStore(): PreviewStore {
  const subjects = new Map<string, PreviewSubject | null>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of [...listeners]) l();
  };
  return {
    get: (key) => subjects.get(key),
    set(key, subject) {
      const old = subjects.get(key);
      if (old !== undefined && (old === subject || (old && subject && old.kind === subject.kind && old.id === subject.id))) return;
      // The same subject is kept as the same object, so a selector sees no change.
      subjects.set(key, subject ? { kind: subject.kind, id: subject.id } : null);
      changed();
    },
    remove(key) {
      if (subjects.delete(key)) changed();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export const PreviewStoreContext = createContext<PreviewStore | null>(null);

const NOTHING = () => () => {};

/** The subject of window `key`, re-rendering when it changes. */
export function usePreviewSubject(key: string | null): PreviewSubject | null | undefined {
  const store = useContext(PreviewStoreContext);
  return useSyncExternalStore(store?.subscribe ?? NOTHING, () => (store && key ? store.get(key) : undefined));
}

/**
 * This window offers previews; the returned function reports what is selected
 * (`null` for nothing). For a screen whose selection lives in a ref or an
 * event rather than in state. Does nothing where there is no pane (phones).
 */
export function usePreviewReporter(): (subject: PreviewSubject | null) => void {
  const store = useContext(PreviewStoreContext);
  const { key } = useWindow().desc;
  const last = useRef<PreviewSubject | null>(null);
  useEffect(() => {
    if (!store) return;
    store.set(key, last.current);
    return () => store.remove(key);
  }, [store, key]);
  return useCallback(
    (subject: PreviewSubject | null) => {
      last.current = subject;
      store?.set(key, subject);
    },
    [store, key],
  );
}

/** This window offers previews, and `subject` is what is selected in it. */
export function usePreview(subject: PreviewSubject | null): void {
  const report = usePreviewReporter();
  const kind = subject?.kind;
  const id = subject?.id;
  useEffect(() => {
    report(kind && id ? { kind, id } : null);
  }, [report, kind, id]);
}

/** `usePreview` as an element, for a screen that offers previews only sometimes (render it or not). */
export function OfferPreview({ subject }: { subject: PreviewSubject | null }): null {
  usePreview(subject);
  return null;
}
