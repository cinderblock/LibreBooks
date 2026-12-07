import { describe, expect, test } from 'bun:test';
import { createFrameStore } from '~/shell/frameStore';
import { CASCADE_STEP, cascade, clampRect, MIN_H, MIN_W, placeNew, resize, tileHorizontally, tileVertically, TITLE_H, type Rect } from './frames';
import type { WindowDesc } from './model';

const area = { w: 1200, h: 800 };

/** Tiles cover the workspace exactly: no gaps, no overlaps. */
function covers(rects: Rect[]) {
  expect(rects.reduce((sum, r) => sum + r.w * r.h, 0)).toBe(area.w * area.h);
  for (const r of rects) {
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(area.w);
    expect(r.y + r.h).toBeLessThanOrEqual(area.h);
  }
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]!;
      const b = rects[j]!;
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap).toBe(false);
    }
}

describe('frame geometry', () => {
  test('Tile Vertically puts up to three side by side, more in a grid, covering the workspace', () => {
    const two = tileVertically(2, area);
    expect(two).toEqual([
      { x: 0, y: 0, w: 600, h: 800 },
      { x: 600, y: 0, w: 600, h: 800 },
    ]);
    for (const n of [1, 2, 3, 4, 5, 7, 10]) {
      expect(tileVertically(n, area)).toHaveLength(n);
      covers(tileVertically(n, area));
    }
  });

  test('Tile Horizontally stacks them one above another', () => {
    expect(tileHorizontally(3, area).map((r) => [r.x, r.w])).toEqual([
      [0, 1200],
      [0, 1200],
      [0, 1200],
    ]);
    for (const n of [1, 3, 4, 5, 8]) covers(tileHorizontally(n, area));
  });

  test('Cascade steps each frame down and right, the same size, wrapping inside the workspace', () => {
    const c = cascade(30, area);
    expect(c[1]!.x - c[0]!.x).toBe(CASCADE_STEP);
    expect(c[1]!.y - c[0]!.y).toBe(CASCADE_STEP);
    expect(new Set(c.map((r) => `${r.w}x${r.h}`)).size).toBe(1);
    for (const r of c) {
      expect(r.x + r.w).toBeLessThanOrEqual(area.w);
      expect(r.y + r.h).toBeLessThanOrEqual(area.h);
    }
  });

  test('a new window cascades from the top one, and goes back to the corner when it would leave the workspace', () => {
    expect(placeNew({ w: 600, h: 400 }, null, area)).toEqual({ x: 0, y: 0, w: 600, h: 400 });
    expect(placeNew({ w: 600, h: 400 }, { x: 100, y: 50, w: 600, h: 400 }, area)).toEqual({ x: 128, y: 78, w: 600, h: 400 });
    expect(placeNew({ w: 600, h: 400 }, { x: 590, y: 390, w: 600, h: 400 }, area)).toEqual({ x: 0, y: 0, w: 600, h: 400 });
    // Bigger than the workspace: it fits.
    expect(placeNew({ w: 5000, h: 5000 }, null, area)).toEqual({ x: 0, y: 0, w: 1200, h: 800 });
  });

  test('a frame stays reachable: its title bar inside, and a grab-width of it on screen', () => {
    expect(clampRect({ x: -2000, y: -50, w: 600, h: 400 }, area)).toEqual({ x: 96 - 600, y: 0, w: 600, h: 400 });
    expect(clampRect({ x: 5000, y: 5000, w: 600, h: 400 }, area)).toEqual({ x: 1200 - 96, y: 800 - TITLE_H, w: 600, h: 400 });
  });

  test('resizing holds the minimum size and the workspace edges', () => {
    const r = { x: 100, y: 100, w: 600, h: 400 };
    expect(resize(r, 'se', 50, 30, area)).toEqual({ x: 100, y: 100, w: 650, h: 430 });
    expect(resize(r, 'e', -1000, 0, area).w).toBe(MIN_W);
    expect(resize(r, 's', 0, 5000, area).h).toBe(700);
    // Dragging the left edge moves x and keeps the right edge where it was.
    const w = resize(r, 'w', -40, 0, area);
    expect([w.x, w.x + w.w]).toEqual([60, 700]);
    const nw = resize(r, 'nw', 1000, 1000, area);
    expect([nw.w, nw.h, nw.x + nw.w, nw.y + nw.h]).toEqual([MIN_W, MIN_H, 700, 500]);
  });
});

describe('frame store', () => {
  const desc = (key: string, kind: WindowDesc['kind'] = 'form'): WindowDesc => ({ key, kind, params: {}, path: `/${key}` });

  test('new windows get frames cascading from the top one; closed ones lose theirs', () => {
    const s = createFrameStore();
    s.sync([desc('a')], ['a']);
    expect(s.get()).toEqual({}); // nothing placed before the workspace is measured
    s.setArea(area);
    s.sync([desc('a'), desc('b')], ['b', 'a']);
    const { a, b } = s.get();
    expect([a!.x, a!.y]).toEqual([0, 0]);
    expect([b!.x, b!.y]).toEqual([CASCADE_STEP, CASCADE_STEP]);
    s.sync([desc('b')], ['b']);
    expect(Object.keys(s.get())).toEqual(['b']);
  });

  test('arranging skips minimized windows and un-maximizes the rest', () => {
    const s = createFrameStore();
    s.setArea(area);
    s.sync([desc('a'), desc('b'), desc('c')], ['c', 'b', 'a']);
    s.setMinimized('b', true);
    s.toggleMaximized('c');
    s.arrange('tile-vertical', ['a', 'b', 'c']);
    const f = s.get();
    expect([f.a!.x, f.a!.w, f.c!.x, f.c!.w, f.c!.maximized]).toEqual([0, 600, 600, 600, false]);
    expect(f.b!.minimized).toBe(true);
  });

  test('a smaller workspace pulls stranded frames back in reach', () => {
    const s = createFrameStore();
    s.setArea(area);
    s.sync([desc('a')], ['a']);
    s.setRect('a', { x: 1000, y: 700, w: 500, h: 300 });
    s.setArea({ w: 600, h: 400 });
    const a = s.get().a!;
    expect(a.x).toBeLessThanOrEqual(600 - 96);
    expect(a.y).toBeLessThanOrEqual(400 - TITLE_H);
  });
});
