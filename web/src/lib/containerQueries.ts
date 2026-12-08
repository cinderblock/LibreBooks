// Layout breakpoints measured on the element itself, not the browser window.
//
// In the Multiple Windows view a window can be a third of the screen wide, so
// a form's field grids follow the width they actually have (Mantine
// `<SimpleGrid type="container" cols={{ base: 1, [CQ.sm]: 2 }}>`). Each is
// Mantine's viewport breakpoint less the shell around a grid in the One Window
// view (icon rail, window padding, a card's padding: about 160px), so a full
// window lays out as it did with media queries.

export const CQ = {
  /** Mantine `xs` (36em = 576px viewport); a little under, so an address's city/state/zip row stays one row in half a form. */
  xs: '400px',
  /** Mantine `sm` (48em = 768px viewport). */
  sm: '600px',
  /** Mantine `md` (62em = 992px viewport). */
  md: '820px',
  /** Mantine `lg` (75em = 1200px viewport). */
  lg: '1040px',
} as const;
