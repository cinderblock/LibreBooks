// Where the next dialog should grow from. A pointer press records its point as
// CSS variables on <html> (an offset from the viewport's centre, which is where
// a centred modal sits); a key press resets them, so a dialog opened from the
// keyboard grows from the focused control. While a dialog or sheet is open the
// point stays put: the Cancel that closes a dialog shouldn't move where it
// shrinks back to, and a dialog opened from a sheet comes from what opened the
// sheet.

const DIALOG = '.mantine-Modal-content, .mantine-Drawer-content';

function set(x: number, y: number) {
  const s = document.documentElement.style;
  s.setProperty('--lb-origin-x', `${Math.round(x)}px`);
  s.setProperty('--lb-origin-y', `${Math.round(y)}px`);
}

function dialogOpen(): boolean {
  return document.querySelector(DIALOG) !== null;
}

let installed = false;

/** Start tracking (once per page). */
export function installOriginTracking() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  set(0, 0);
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (dialogOpen()) return;
      set(e.clientX - window.innerWidth / 2, e.clientY - window.innerHeight / 2);
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      if (dialogOpen()) return;
      // From the focused control when there is one, so Enter on a button still grows from it.
      const el = document.activeElement;
      if (el instanceof HTMLElement && el !== document.body) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          set(r.left + r.width / 2 - window.innerWidth / 2, r.top + r.height / 2 - window.innerHeight / 2);
          return;
        }
      }
      set(0, 0);
    },
    { capture: true, passive: true },
  );
}
