// The colours. One green (QuickBooks users read green as "the books"), tuned so
// a filled button's white text passes WCAG AA (shade 6 on white is 4.7:1), a
// cool slate neutral scale in place of Mantine's grey, and a dark scale with
// real elevation steps (body 7, raised 6, overlay 5, borders 4).

import type { MantineColorsTuple } from '@mantine/core';

export const brand: MantineColorsTuple = [
  '#ecf9f2',
  '#d5f1e2',
  '#aae2c6',
  '#7dd2a8',
  '#4dbd88',
  '#27a56d',
  '#178452',
  '#126d44',
  '#0e5737',
  '#0a422a',
];

/** Slate: a hint of blue keeps white sheets on a grey canvas from looking muddy. */
export const slate: MantineColorsTuple = [
  '#f7f8fa',
  '#eff1f5',
  '#e2e6ec',
  '#d1d7df',
  '#b3bbc7',
  '#8a94a3',
  '#5f6979',
  '#475060',
  '#2e3441',
  '#1b2029',
];

/** Dark mode: 0 text … 2 secondary text … 4 borders, 5 overlays, 6 raised, 7 body, 8 canvas. */
export const ink: MantineColorsTuple = [
  '#e4e7ed',
  '#bcc2cc',
  '#949cab',
  '#6a7281',
  '#3d4451',
  '#2f3541',
  '#252a34',
  '#1c2029',
  '#14171e',
  '#0e1015',
];
