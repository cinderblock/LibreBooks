// The Mantine theme: type, motion and the defaults every overlay shares.
//
// Motion rules (see plans/ui-polish.md): short, transform/opacity only, never in
// the way of typing. Dialogs grow from what opened them and shrink back to it
// (`origin.ts` keeps the point); dropdowns unfold from their anchor's side (the
// transform origin follows `data-position`, in `motion.css`); sheets slide.

import { createTheme, rem, type MantineTransition } from '@mantine/core';
import { brand, ink, slate } from './palette';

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
  // `teal` and `green` are the success colour in places; they are the brand green too.
  colors: { brand, teal: brand, green: brand, gray: slate, dark: ink },
  primaryColor: 'brand',
  primaryShade: { light: 6, dark: 6 },
  white: '#ffffff',
  black: slate[9],
  defaultRadius: 'md',
  radius: { xs: rem(2), sm: rem(4), md: rem(6), lg: rem(10), xl: rem(16) },
  // Dense, as an accounting app should be: 14px body, 13px controls.
  fontSizes: { xs: rem(12), sm: rem(13), md: rem(14), lg: rem(16), xl: rem(20) },
  lineHeights: { xs: '1.4', sm: '1.45', md: '1.5', lg: '1.5', xl: '1.4' },
  spacing: { xs: rem(8), sm: rem(12), md: rem(16), lg: rem(24), xl: rem(32) },
  shadows: {
    xs: '0 1px 2px rgb(16 24 40 / 0.06)',
    sm: '0 1px 2px rgb(16 24 40 / 0.06), 0 1px 3px rgb(16 24 40 / 0.08)',
    md: '0 2px 4px -1px rgb(16 24 40 / 0.06), 0 4px 10px -2px rgb(16 24 40 / 0.10)',
    lg: '0 4px 8px -2px rgb(16 24 40 / 0.06), 0 12px 24px -4px rgb(16 24 40 / 0.14)',
    xl: '0 8px 16px -4px rgb(16 24 40 / 0.08), 0 24px 48px -8px rgb(16 24 40 / 0.20)',
  },
  cursorType: 'pointer',
  respectReducedMotion: true,
  // A filled yellow or lime badge gets dark text, not white it can't carry.
  autoContrast: true,
  // Inter (self-hosted, `@fontsource-variable/inter`) with optical sizing; sans-serif all the way down.
  fontFamily: '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  headings: {
    fontFamily: '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    fontWeight: '650',
    sizes: {
      h1: { fontSize: rem(24), lineHeight: '1.25' },
      h2: { fontSize: rem(20), lineHeight: '1.3' },
      h3: { fontSize: rem(17), lineHeight: '1.35' },
      h4: { fontSize: rem(15), lineHeight: '1.4' },
      h5: { fontSize: rem(14), lineHeight: '1.4' },
      h6: { fontSize: rem(13), lineHeight: '1.4' },
    },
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
