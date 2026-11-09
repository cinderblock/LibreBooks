// Window code that loads when first needed, and can be fetched ahead of time.
//
// `React.lazy` alone suspends on first render even when the module is already
// in memory (it waits a tick for its promise), so a window prefetched during
// idle time would still flash its fallback. A preloaded window renders straight
// away instead. Which of the two a window uses is decided once, when it mounts:
// switching from the lazy wrapper to the loaded component later would be a
// different component type to React and remount the window, losing its state.

import { Center, Loader } from '@mantine/core';
import { lazy, useEffect, useState, type ComponentType, type ReactNode } from 'react';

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
        throw e;
      },
    );
    return pending;
  };
  function Component(props: P) {
    // A lazy wrapper per mount: one that failed to load stays failed, and
    // closing the broken window and opening it again should try again.
    const [Use] = useState<ComponentType<P>>(() => loaded ?? (lazy(async () => ({ default: await preload() })) as unknown as ComponentType<P>));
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
