// What a piece of feedback is about: the element someone pointed at, said the
// way a developer can find it again (its role and accessible name, a CSS path
// from its window, where it was on screen).

import type { FeedbackTarget } from '~/api/types';

/** Marks the feedback UI itself: never picked, never in the screenshot. */
export const FEEDBACK_UI_ATTR = 'data-feedback-ui';

const MAX_TEXT = 200;
const MAX_NAME = 200;
const MAX_PATH = 12;

/** Elements worth naming rather than whatever is innermost under the pointer (an icon's path, a span in a button). */
const MEANINGFUL =
  'button, a[href], input, select, textarea, label, summary, [role], [data-testid], th, td, tr, li, h1, h2, h3, h4, h5, h6, img, [contenteditable="true"]';

/**
 * The element to describe when the pointer is over `el`: the nearest
 * meaningful ancestor within a few levels (a button rather than its icon),
 * otherwise `el` itself. `null` for the feedback UI and the page itself.
 */
export function pickTarget(el: Element | null): Element | null {
  if (!el || el.closest(`[${FEEDBACK_UI_ATTR}]`)) return null;
  // Inside an SVG, the SVG's own host is what a person sees.
  let start: Element = el;
  const svg = el.closest('svg');
  if (svg?.parentElement) start = svg.parentElement;
  let cur: Element | null = start;
  for (let depth = 0; cur && depth < 4; depth++, cur = cur.parentElement) {
    if (cur.matches(MEANINGFUL)) return cur;
  }
  if (start === document.body || start === document.documentElement) return null;
  return start;
}

const IMPLICIT_ROLES: Record<string, string> = {
  a: 'link',
  article: 'article',
  aside: 'complementary',
  button: 'button',
  dialog: 'dialog',
  footer: 'contentinfo',
  form: 'form',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  header: 'banner',
  img: 'img',
  li: 'listitem',
  main: 'main',
  nav: 'navigation',
  ol: 'list',
  select: 'combobox',
  table: 'table',
  tbody: 'rowgroup',
  td: 'cell',
  textarea: 'textbox',
  th: 'columnheader',
  thead: 'rowgroup',
  tr: 'row',
  ul: 'list',
};

const INPUT_ROLES: Record<string, string> = {
  button: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  search: 'searchbox',
  submit: 'button',
  reset: 'button',
  number: 'spinbutton',
};

/** Its ARIA role, explicit or implied by its tag. */
export function roleOf(el: Element): string | undefined {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') return INPUT_ROLES[(el.getAttribute('type') ?? 'text').toLowerCase()] ?? 'textbox';
  if (tag === 'a' && !el.hasAttribute('href')) return undefined;
  return IMPLICIT_ROLES[tag];
}

/** Collapse whitespace and cut to `max` characters. */
export function clean(s: string | null | undefined, max: number): string | undefined {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function textOf(el: Element): string | undefined {
  return clean((el as HTMLElement).innerText ?? el.textContent, MAX_TEXT);
}

/** Roughly what a screen reader would call it: aria-label(ledby), its label, alt, placeholder, then its text. */
export function accessibleName(el: Element): string | undefined {
  const aria = clean(el.getAttribute('aria-label'), MAX_NAME);
  if (aria) return aria;
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const text = by
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ');
    const named = clean(text, MAX_NAME);
    if (named) return named;
  }
  const id = el.getAttribute('id');
  if (id && /^(input|select|textarea)$/i.test(el.tagName)) {
    const label = el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`);
    const named = clean(label?.textContent, MAX_NAME);
    if (named) return named;
  }
  const wrapping = el.closest('label');
  if (wrapping && wrapping !== el) {
    const named = clean(wrapping.textContent, MAX_NAME);
    if (named) return named;
  }
  return clean(el.getAttribute('alt') ?? el.getAttribute('placeholder'), MAX_NAME) ?? clean(textOf(el), MAX_NAME);
}

/**
 * A CSS path from `root` (its window, or the page) to `el`: ids where there
 * are stable-looking ones, test ids, otherwise tag:nth-of-type. At most
 * twelve steps, nearest last.
 */
export function cssPath(el: Element, root: Element | null): string {
  const steps: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== root && cur !== document.documentElement && steps.length < MAX_PATH) {
    const testId = cur.getAttribute('data-testid');
    const id = cur.getAttribute('id');
    if (testId) {
      steps.unshift(`[data-testid="${testId}"]`);
      break;
    }
    // React's generated ids (`:r1:`, `mantine-r1`) change every load: not worth keeping.
    if (id && !/^(:|mantine-|radix-)|\d{3,}/.test(id)) {
      steps.unshift(`#${CSS.escape(id)}`);
      break;
    }
    const tag = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
    steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
    cur = parent;
  }
  return steps.join(' > ');
}

/** The window an element is in (its frame in the window host), if any. */
export function windowOf(el: Element): Element | null {
  return el.closest('[data-window]');
}

/** Everything about the element a developer needs to find it again. */
export function describeTarget(el: Element): FeedbackTarget {
  const r = el.getBoundingClientRect();
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    selector: cssPath(el, windowOf(el)),
    tag: el.tagName.toLowerCase(),
    role: roleOf(el),
    name: accessibleName(el),
    text: textOf(el),
    test_id: el.getAttribute('data-testid') ?? undefined,
    rect: { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) },
  };
}
