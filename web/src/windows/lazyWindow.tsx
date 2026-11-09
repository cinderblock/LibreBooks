// Window code that loads when first needed, and can be fetched ahead of time.
//
// `React.lazy` alone suspends on first render even when the module is already
// in memory (it waits a tick for its promise), so a window prefetched during
// idle time would still flash its fallback. A preloaded window renders straight
// away instead. Which of the two a window uses is decided once, when it mounts:
// switching from the lazy wrapper to the loaded component later would be a
// different component type to React and remount the window, losing its state.
//
// Code that fails to download rejects as a `CodeLoadError`, so the window's
// error boundary can tell it from a bug and offer a reload (see codeLoad.ts).

import { Center, Loader } from '@mantine/core';
import { lazy, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { CodeLoadError, loadGeneration, markShown } from './codeLoad';

export interface LazyWindow<P> {
  Component: (props: P) => ReactNode;
  /** Start loading (idempotent); resolves when the code is ready. */
  preload(): Promise<unknown>;
}

export function lazyWindow<P extends object>(load: () => Promise<ComponentType<P>>): LazyWindow<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const preload = () => {
    pending ??= load().then(
      (c) => (loaded = c),
      (e: unknown) => {
        // A failed fetch (offline, a deploy replaced the files) may work next time.
        pending = null;
        throw new CodeLoadError(e);
      },
    );
    return pending;
  };
  // One lazy wrapper shared by every mount, kept until someone asks to try
  // again (a window's "Try again", or opening it anew after a failure was
  // shown). Not one per mount: a first render React doesn't commit (the one
  // that suspends) runs a state initializer again, so a per-mount wrapper that
  // failed would be replaced by a fresh one that suspends again, forever, and
  // the window would never get to show the error.
  let current: { Use: ComponentType<P>; generation: number; failed: boolean } | null = null;
  const lazyComponent = (): ComponentType<P> => {
    if (!current || (current.failed && current.generation < loadGeneration())) {
      const entry = { Use: null as unknown as ComponentType<P>, generation: loadGeneration(), failed: false };
      entry.Use = lazy(async () => {
        try {
          return { default: await preload() };
        } catch (e) {
          entry.failed = true;
          markShown(e); // this window's panel reports it
          throw e;
        }
      }) as unknown as ComponentType<P>;
      current = entry;
    }
    return current.Use;
  };
  function Component(props: P) {
    // Decided once per mount (see the top of the file).
    const [Use] = useState<ComponentType<P>>(() => loaded ?? lazyComponent());
    return <Use {...props} />;
  }
  return { Component, preload };
}

/**
 * While a window's code loads: nothing for the first moment (it's usually
 * prefetched, or quick), then a small spinner so a slow network doesn't look
 * like a dead window.
 */
export function WindowLoading() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 150);
    return () => clearTimeout(t);
  }, []);
  return show ? (
    <Center p="xl" aria-busy="true">
      <Loader size="sm" type="dots" />
    </Center>
  ) : null;
}
