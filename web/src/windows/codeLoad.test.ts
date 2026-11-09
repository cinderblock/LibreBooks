import { afterEach, describe, expect, test } from 'bun:test';
import { checkForUpdate, CodeLoadError, isCodeLoadError, moduleScripts, setBootScriptsForTest } from './codeLoad';

const page = (entry: string) => `<!doctype html><html><head>
  <script src="/boot-check.js"></script>
  <script type="module" crossorigin src="${entry}"></script>
  <link rel="modulepreload" crossorigin href="/assets/react-abc.js">
</head><body><div id="root"></div></body></html>`;

const respond = (body: string, status = 200) => () => Promise.resolve(new Response(body, { status }));

describe('chunk errors', () => {
  test('a window whose code failed to download, in each browser’s words', () => {
    expect(isCodeLoadError(new CodeLoadError(new TypeError('x')))).toBe(true);
    expect(isCodeLoadError(new TypeError('Failed to fetch dynamically imported module: http://h/assets/Find-1a2b.js'))).toBe(true);
    expect(isCodeLoadError(new TypeError('error loading dynamically imported module: http://h/assets/Find-1a2b.js'))).toBe(true);
    expect(isCodeLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isCodeLoadError(new Error('Unable to preload CSS for /assets/forms-9f.css'))).toBe(true);
  });
  test('a bug in a window is not a download problem', () => {
    expect(isCodeLoadError(new TypeError("Cannot read properties of undefined (reading 'lines')"))).toBe(false);
    expect(isCodeLoadError(new Error('Failed to fetch'))).toBe(false); // an API call, not a chunk
    expect(isCodeLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isCodeLoadError(null)).toBe(false);
  });
});

describe('update check', () => {
  afterEach(() => setBootScriptsForTest(null));

  test('module scripts: only type=module with a src, as paths', () => {
    expect(moduleScripts(page('/assets/index-AAA.js'), 'http://h/c/x/home')).toEqual(['/assets/index-AAA.js']);
    expect(moduleScripts(`<script type=module src=./a.js></script><script type="module">inline()</script>`, 'http://h/')).toEqual(['/a.js']);
  });
  test('a new entry script means a new version', async () => {
    setBootScriptsForTest(['/assets/index-AAA.js']);
    expect(await checkForUpdate(respond(page('/assets/index-BBB.js')))).toBe('updated');
    expect(await checkForUpdate(respond(page('/assets/index-AAA.js')))).toBe('same');
  });
  test("a server that can't be reached, or answers with something else, isn't an update", async () => {
    setBootScriptsForTest(['/assets/index-AAA.js']);
    expect(await checkForUpdate(() => Promise.reject(new TypeError('Failed to fetch')))).toBe('unreachable');
    expect(await checkForUpdate(respond('Bad gateway', 502))).toBe('unreachable');
    expect(await checkForUpdate(respond('<html><body>Sign in to the Wi-Fi</body></html>'))).toBe('unreachable');
  });
});
