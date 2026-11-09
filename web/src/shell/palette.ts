// The command palette's open/closed state, kept apart from the palette itself
// so the shell's search buttons and shortcuts can open it without importing
// its component, and the palette can ask only "am I open?".

import { createSpotlight } from '@mantine/spotlight';
import { useSyncExternalStore } from 'react';

export const [paletteStore, palette] = createSpotlight();

/** Whether the palette is open (re-renders on that alone, not on its selection or query). */
export function usePaletteOpen(): boolean {
  return useSyncExternalStore(paletteStore.subscribe, () => paletteStore.getState().opened);
}
