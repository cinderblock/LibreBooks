// When a window's code doesn't download. The app is split into chunks with
// hashed names that load as windows open; a server update replaces those files,
// so a tab left open across an update asks for chunks that no longer exist. The
// same failure also comes from a dropped connection. The two need different
// answers: after an update only a reload helps; a network blip may pass.

/** A window's code (or something it imports on demand) failed to download. */
export class CodeLoadError extends Error {
  constructor(cause: unknown) {
    super(`The code for this window didn't download (${cause instanceof Error ? cause.message : String(cause)})`, { cause });
    this.name = 'CodeLoadError';
  }
}

// What browsers and Vite say when a module or its preloaded CSS doesn't load.
const CHUNK_MESSAGES = [
  /Failed to fetch dynamically imported module/i, // Chromium
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // Vite's preload helper
  /'text\/html' is not a valid JavaScript MIME type/i, // a server answering a missing chunk with the app's page
];

// Once a window has shown a download failure, a new generation starts: code
// that failed in an earlier one gets a fresh attempt the next time a window
// mounts it (Try again, or closing and reopening). Until then a failure stays
// a failure, so a window that can't load settles on saying so instead of
// retrying in a loop.
let generation = 0;
export function loadGeneration(): number {
  return generation;
}
export function retryCodeLoads(): void {
  generation++;
}

// Failures a window is already showing (its own panel says what to do), so
// the app-wide notice for Vite's `vite:preloadError` doesn't say it twice.
const shown = new WeakSet<object>();
export function markShown(e: unknown): void {
  if (typeof e === 'object' && e) {
    shown.add(e);
    if ('cause' in e && typeof e.cause === 'object' && e.cause) shown.add(e.cause);
  }
}
export function isShown(e: unknown): boolean {
  return typeof e === 'object' && !!e && shown.has(e);
}

/** Whether an error is a chunk that didn't download, rather than a bug in the window. */
export function isCodeLoadError(e: unknown): boolean {
  if (e instanceof CodeLoadError) return true;
  if (!(e instanceof Error)) return false;
  if (e.name === 'ChunkLoadError') return true;
  return CHUNK_MESSAGES.some((re) => re.test(e.message));
}

/** The module scripts a page starts from (in a build, the hashed entry), as sorted paths. */
export function moduleScripts(html: string, base: string): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\btype\s*=\s*["']?module\b/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = src?.[1] ?? src?.[2] ?? src?.[3];
    if (value) out.push(new URL(value, base).pathname);
  }
  return out.sort();
}

export type UpdateCheck = 'updated' | 'same' | 'unreachable';

// Whether the person has been told a new version is waiting (by a window's
// panel or the app-wide notice): once is enough.
let announced = false;
export function announceUpdate(): void {
  announced = true;
}
export function updateAnnounced(): boolean {
  return announced;
}

/** The page as it was when this tab loaded it: what "updated" is measured against. */
let bootScripts: string[] | null = null;
export function rememberBootPage(): void {
  if (bootScripts || typeof document === 'undefined') return;
  bootScripts = moduleScripts(document.documentElement.outerHTML, location.href);
}

/**
 * Ask the server for the app's page and compare its scripts with the ones this
 * tab started from: different scripts mean a new version was installed.
 */
export async function checkForUpdate(fetchPage: () => Promise<Response> = () => fetch('/', { cache: 'no-store', headers: { Accept: 'text/html' } })): Promise<UpdateCheck> {
  const before = bootScripts ?? [];
  try {
    const res = await fetchPage();
    if (!res.ok) return 'unreachable';
    const now = moduleScripts(await res.text(), typeof location === 'undefined' ? 'http://localhost/' : location.href);
    if (now.length === 0) return 'unreachable'; // not the app's page (a captive portal, a proxy's error)
    return now.join('\n') === before.join('\n') ? 'same' : 'updated';
  } catch {
    return 'unreachable';
  }
}

/** For tests: start from a known page. */
export function setBootScriptsForTest(scripts: string[] | null): void {
  bootScripts = scripts;
}
