// A company's theme colour (its information's `theme_color`), so two companies
// open side by side are told apart at a glance. The app owns the accent; the
// company shell sets it while it's mounted and clears it on leaving. One
// company per browser window or tab, so one accent per document.
//
// What it colours: Mantine's primary colour (buttons, links, selection, and the
// `--lb-accent-*` tokens that follow it), a band along the top of the window
// (`tokens.css`, under `:root[data-company-color]`), and the favicon.

import { DEFAULT_THEME, MantineProvider } from '@mantine/core';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CompanyColor } from '~/api/types';
import { theme } from './index';
import { brand } from './palette';

/** The colours a company can wear, in the order the chooser shows them. */
export const COMPANY_COLORS: readonly CompanyColor[] = ['blue', 'indigo', 'violet', 'grape', 'pink', 'red', 'orange', 'cyan'];

const LABELS: Record<CompanyColor, string> = { blue: 'Blue', indigo: 'Indigo', violet: 'Violet', grape: 'Grape', pink: 'Pink', red: 'Red', orange: 'Orange', cyan: 'Cyan' };

export function colorLabel(c: CompanyColor | null | undefined): string {
  return c ? LABELS[c] : 'Green (LibreBooks)';
}

/** A colour's swatch: the shade a filled button wears (6). Green is the brand's. */
export function swatch(c: CompanyColor | null | undefined): string {
  return c ? DEFAULT_THEME.colors[c]![6] : brand[6];
}

const SetAccent = createContext<(c: CompanyColor | null) => void>(() => {});

/** MantineProvider with the current company's colour as the primary colour. */
export function AccentMantineProvider({ children }: { children: ReactNode }) {
  const [accent, setAccent] = useState<CompanyColor | null>(null);
  const themed = useMemo(() => (accent ? { ...theme, primaryColor: accent } : theme), [accent]);
  return (
    <MantineProvider theme={themed} defaultColorScheme="auto">
      <SetAccent.Provider value={setAccent}>{children}</SetAccent.Provider>
    </MantineProvider>
  );
}

/** The app's icon in a company's colour, as a data URL (the favicon). */
export function companyIconUrl(c: CompanyColor): string {
  const scale = DEFAULT_THEME.colors[c]!;
  const [dark, light] = [scale[8], scale[2]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${dark}"/><path d="M18 14h8v30h20v6H18z" fill="#fff"/><path d="M34 14H46A7 7 0 0 1 51.69 25.08A7.5 7.5 0 0 1 46.5 38H34zM40 19H46a2 2 0 0 1 0 4H40zM40 28H46.5a2.5 2.5 0 0 1 0 5H40z" fill="${light}" fill-rule="evenodd"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** While mounted, the document wears `color` (none: LibreBooks green). */
export function useCompanyAccent(color: CompanyColor | null | undefined) {
  const set = useContext(SetAccent);
  const c = color ?? null;
  useEffect(() => {
    set(c);
    const root = document.documentElement;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const before = icon?.getAttribute('href') ?? null;
    if (c) {
      root.dataset.companyColor = c;
      if (icon) icon.href = companyIconUrl(c);
    }
    return () => {
      set(null);
      delete root.dataset.companyColor;
      if (icon && before !== null) icon.setAttribute('href', before);
    };
  }, [c, set]);
}
