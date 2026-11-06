// The Mantine theme: type, motion and the defaults every overlay shares.
//
// Motion rules (see plans/ui-polish.md): short, transform/opacity only, never in
// the way of typing. Dialogs grow from what opened them and shrink back to it
// (`origin.ts` keeps the point); dropdowns unfold from their anchor's side (the
// transform origin follows `data-position`, in `motion.css`); sheets slide.

import { createTheme, type MantineTransition } from '@mantine/core';

/** Durations (ms), mirrored as CSS variables in `motion.css`. */
export const DURATION = { fast: 120, base: 180, slow: 240 } as const;

/** Decelerate in, accelerate out. */
export const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
export const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

/** A centred dialog: grows from the press that opened it (`--lb-origin-*`), shrinks back there. */
export const fromOrigin: MantineTransition = {
  in: { opacity: 1, transform: 'translate(0, 0) scale(1)' },
  out: { opacity: 0, transform: 'translate(var(--lb-origin-x, 0px), var(--lb-origin-y, 0px)) scale(0.4)' },
  common: { transformOrigin: 'center' },
  transitionProperty: 'transform, opacity',
};

/** A dropdown: unfolds from its anchor (origin set per placement in `motion.css`). */
export const unfold: MantineTransition = {
  in: { opacity: 1, transform: 'scale(1)' },
  out: { opacity: 0, transform: 'scale(0.96)' },
  transitionProperty: 'transform, opacity',
};

/** Every dropdown's transition props (menus, popovers, comboboxes). */
export const dropdown = { transition: unfold, duration: DURATION.fast, exitDuration: 90, timingFunction: EASE_OUT };

export const theme = createTheme({
  primaryColor: 'teal',
  defaultRadius: 'sm',
  cursorType: 'pointer',
  respectReducedMotion: true,
  // Inter (self-hosted, `@fontsource-variable/inter`) with optical sizing; sans-serif all the way down.
  fontFamily: '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  headings: {
    fontFamily: '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    fontWeight: '650',
  },
  components: {
    Modal: {
      defaultProps: {
        centered: true,
        transitionProps: { transition: fromOrigin, duration: DURATION.slow, exitDuration: DURATION.base, timingFunction: EASE_OUT },
        overlayProps: { backgroundOpacity: 0.4, blur: 2 },
      },
    },
    Drawer: {
      defaultProps: {
        transitionProps: { duration: DURATION.slow, exitDuration: DURATION.base, timingFunction: EASE_OUT },
        overlayProps: { backgroundOpacity: 0.4, blur: 2 },
      },
    },
    Popover: { defaultProps: { transitionProps: dropdown } },
    Menu: { defaultProps: { transitionProps: dropdown } },
    Combobox: { defaultProps: { transitionProps: dropdown } },
    Select: { defaultProps: { comboboxProps: { transitionProps: dropdown } } },
    MultiSelect: { defaultProps: { comboboxProps: { transitionProps: dropdown } } },
    Autocomplete: { defaultProps: { comboboxProps: { transitionProps: dropdown } } },
    TagsInput: { defaultProps: { comboboxProps: { transitionProps: dropdown } } },
    HoverCard: { defaultProps: { transitionProps: dropdown } },
    Tooltip: {
      defaultProps: {
        openDelay: 300,
        transitionProps: { transition: unfold, duration: DURATION.fast, exitDuration: 60, timingFunction: EASE_OUT },
      },
    },
    Collapse: { defaultProps: { transitionDuration: DURATION.base, transitionTimingFunction: EASE_OUT } },
  },
});
