// Where windows stand in QBD's "Multiple Windows" desktop view: overlapping
// frames inside the workspace. Pure geometry (placement, the Window menu's
// Cascade and Tile, keeping a frame reachable), so it can be tested without a
// browser. Sizes and positions are CSS pixels relative to the workspace.

import type { WindowKind } from './model';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Frame extends Rect {
  minimized: boolean;
  maximized: boolean;
}

export interface Area {
  w: number;
  h: number;
}

/** A frame's title bar height; the part that must stay reachable to drag it back. */
export const TITLE_H = 32;
/** The smallest a frame may be made: enough for a list or a form's header to stay usable. */
export const MIN_W = 360;
export const MIN_H = 220;
/** QBD's cascade step: each window down and right of the one before. */
export const CASCADE_STEP = 28;
/** How much of a frame must stay inside the workspace horizontally, so it can be dragged back. */
const KEEP_VISIBLE = 96;

/** A new window's size by kind, before the user has sized one of that kind. */
export function defaultSize(kind: WindowKind): { w: number; h: number } {
  switch (kind) {
    case 'form':
    case 'check':
    case 'txn':
    case 'reconcile':
    case 'statement-charges':
      return { w: 1000, h: 700 };
    case 'report':
    case 'reports':
    case 'register':
    case 'feeds':
      return { w: 1040, h: 680 };
    case 'customers':
    case 'vendors':
    case 'employees':
      return { w: 1000, h: 640 };
    case 'accounts':
    case 'list':
    case 'memorized':
    case 'attachments':
      return { w: 760, h: 600 };
    case 'record':
      return { w: 760, h: 620 };
    default:
      return { w: 900, h: 640 };
  }
}

/** A size that fits the workspace and isn't below the minimum (unless the workspace itself is smaller). */
function fit(size: { w: number; h: number }, area: Area): { w: number; h: number } {
  return {
    w: Math.max(Math.min(MIN_W, area.w), Math.min(size.w, area.w)),
    h: Math.max(Math.min(MIN_H, area.h), Math.min(size.h, area.h)),
  };
}

/**
 * Keep a frame reachable: its title bar inside the workspace vertically, and
 * at least a grab-width of it inside horizontally. Its size is left alone.
 */
export function clampRect(r: Rect, area: Area): Rect {
  const x = Math.min(Math.max(r.x, KEEP_VISIBLE - r.w), Math.max(0, area.w - KEEP_VISIBLE));
  const y = Math.min(Math.max(r.y, 0), Math.max(0, area.h - TITLE_H));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(r.w), h: Math.round(r.h) };
}

/**
 * Where a newly opened window goes: one cascade step down and right of the
 * top-most open frame (QBD's placement), or the top-left corner; back to the
 * corner when the step would push it out of the workspace.
 */
export function placeNew(size: { w: number; h: number }, top: Rect | null, area: Area): Rect {
  const s = fit(size, area);
  let x = top ? top.x + CASCADE_STEP : 0;
  let y = top ? top.y + CASCADE_STEP : 0;
  if (x + s.w > area.w) x = 0;
  if (y + s.h > area.h) y = 0;
  return { x, y, ...s };
}

/**
 * Window → Cascade: every frame the same size, each a step down and right of
 * the one behind it, in z-order (bottom first), wrapping back to the corner
 * when the next step would leave the workspace.
 */
export function cascade(count: number, area: Area): Rect[] {
  const s = fit({ w: Math.round(area.w * 0.7), h: Math.round(area.h * 0.75) }, area);
  const room = Math.max(1, Math.floor(Math.min(area.w - s.w, area.h - s.h) / CASCADE_STEP) + 1);
  return Array.from({ length: count }, (_, i) => {
    const n = i % room;
    return { x: n * CASCADE_STEP, y: n * CASCADE_STEP, ...s };
  });
}

/** Split `total` pixels into `n` whole parts that add back up to `total`. */
function split(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => (i < total - base * n ? base + 1 : base));
}

/**
 * A grid of `count` tiles: `major` lines (columns for vertical, rows for
 * horizontal), the last line taking whatever tiles are left over, so the
 * workspace is covered with no gaps.
 */
function grid(count: number, area: Area, vertical: boolean): Rect[] {
  if (count === 0) return [];
  // Up to three windows tile in one line (side by side, or one above another); more make a grid.
  const lines = count <= 3 ? count : Math.ceil(Math.sqrt(count));
  const perLine = count <= 3 ? 1 : Math.ceil(count / lines);
  const out: Rect[] = [];
  const majors = split(vertical ? area.w : area.h, lines);
  let offset = 0;
  let left = count;
  for (let l = 0; l < lines && left > 0; l++) {
    const n = Math.min(perLine, left);
    const minors = split(vertical ? area.h : area.w, n);
    let m = 0;
    for (let i = 0; i < n; i++) {
      out.push(vertical ? { x: offset, y: m, w: majors[l]!, h: minors[i]! } : { x: m, y: offset, w: minors[i]!, h: majors[l]! });
      m += minors[i]!;
    }
    offset += majors[l]!;
    left -= n;
  }
  return out;
}

/** Window → Tile Vertically: side by side (columns). */
export function tileVertically(count: number, area: Area): Rect[] {
  return grid(count, area, true);
}

/** Window → Tile Horizontally: one above another (rows). */
export function tileHorizontally(count: number, area: Area): Rect[] {
  return grid(count, area, false);
}

/** Which edges a resize handle moves. */
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** A frame resized by dragging `edge` by (dx, dy), held at the minimum size and inside the workspace. */
export function resize(r: Rect, edge: Edge, dx: number, dy: number, area: Area): Rect {
  let { x, y, w, h } = r;
  if (edge.includes('e')) w = Math.min(Math.max(MIN_W, w + dx), area.w - x);
  if (edge.includes('s')) h = Math.min(Math.max(MIN_H, h + dy), area.h - y);
  if (edge.includes('w')) {
    const nx = Math.min(Math.max(0, x + dx), x + w - MIN_W);
    w += x - nx;
    x = nx;
  }
  if (edge.includes('n')) {
    const ny = Math.min(Math.max(0, y + dy), y + h - MIN_H);
    h += y - ny;
    y = ny;
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}
