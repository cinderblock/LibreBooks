// Guard for src/theme/mantineStyles.ts: the app loads Mantine's CSS per
// component, so a component used without its stylesheet would render unstyled
// with no error. This test works out exactly which stylesheets the code needs
// and fails, printing the corrected import list, when they differ.
//
// How "needs" is worked out, using Mantine's own build output rather than a
// hand-kept table:
//  1. Every name the app imports from `@mantine/*` (all of src/, any form of
//     named import, `type` imports skipped).
//  2. From each name's module in the package's `esm/` build, every module it
//     imports, transitively. That reaches subcomponents (`Table.Td` lives in
//     Table's graph), components used inside others (Select → InputBase →
//     Input, Combobox → Popover) and the core components the add-on packages
//     (dates, notifications, spotlight) use.
//  3. Every Mantine CSS module (`X.module.mjs`, the class names `m_xxxxxxxx`)
//     in that graph. Mantine ships one stylesheet per CSS module:
//     `@mantine/core/styles/X.css`; the add-on packages ship one `styles.css`.
// Order follows Mantine's full `styles.css`, so overrides between components
// (an Input inside a Combobox…) cascade as they do with the full sheet.

import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const web = resolve(import.meta.dir, '../..');
const src = join(web, 'src');
const pkgDir = (pkg: string) => join(web, 'node_modules', '@mantine', pkg);
const STYLES_FILE = join(src, 'theme', 'mantineStyles.ts');
/** Always needed, first, in this order (Mantine's docs). */
const BASE = ['@mantine/core/styles/baseline.css', '@mantine/core/styles/default-css-variables.css', '@mantine/core/styles/global.css'];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Named, non-type imports per specifier: `import { A, type B, C as D } from 'x'`. */
function namedImports(code: string): { from: string; names: string[] }[] {
  const out: { from: string; names: string[] }[] = [];
  for (const m of code.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    if (m[1]) continue;
    const names = m[2]!
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('type '))
      .map((s) => s.split(/\s+as\s+/)[0]!.trim());
    out.push({ from: m[3]!, names });
  }
  return out;
}

/** Every module specifier a built ESM file imports or re-exports. */
function specifiers(code: string): string[] {
  return [...code.matchAll(/(?:^|\n)\s*(?:import|export)\s*(?:[\s\S]*?\bfrom\s*)?["']([^"']+)["']/g)].map((m) => m[1]!);
}

/** export name → file, from a package's `esm/index.mjs`. */
const indexCache = new Map<string, Map<string, string>>();
function packageIndex(pkg: string): Map<string, string> {
  let map = indexCache.get(pkg);
  if (map) return map;
  map = new Map();
  const esm = join(pkgDir(pkg), 'esm');
  for (const { from, names } of namedImports(readFileSync(join(esm, 'index.mjs'), 'utf8'))) {
    if (!from.startsWith('.')) continue;
    for (const n of names) map.set(n, resolve(esm, from));
  }
  indexCache.set(pkg, map);
  return map;
}

/** The package a file under node_modules/@mantine/<pkg>/ belongs to. */
function packageOf(file: string): string {
  const m = /@mantine[\\/](core|dates|notifications|spotlight)[\\/]esm/.exec(file);
  if (!m) throw new Error(`not a Mantine module: ${file}`);
  return m[1]!;
}

interface Needs {
  /** Stylesheet specifiers, unordered. */
  sheets: Set<string>;
  /** Which app names led to each stylesheet (for the failure message). */
  why: Map<string, Set<string>>;
}

function analyse(): Needs {
  const sheets = new Set<string>();
  const why = new Map<string, Set<string>>();
  const edges = new Map<string, string[]>();

  /** A built file's direct dependencies (relative, plus core by bare name), or its stylesheet. */
  const depsOf = (file: string): string[] => {
    let deps = edges.get(file);
    if (deps) return deps;
    const pkg = packageOf(file);
    const cssModule = /^(.+)\.module\.mjs$/.exec(file.replace(/\\/g, '/').split('/').pop()!);
    if (cssModule) {
      const sheet = pkg === 'core' ? `@mantine/core/styles/${cssModule[1]}.css` : `@mantine/${pkg}/styles.css`;
      const path = pkg === 'core' ? join(pkgDir('core'), 'styles', `${cssModule[1]}.css`) : join(pkgDir(pkg), 'styles.css');
      if (!existsSync(path)) throw new Error(`Mantine changed layout: ${relative(web, file)} has no ${sheet}`);
      deps = [`css:${sheet}`];
    } else {
      const code = readFileSync(file, 'utf8');
      deps = specifiers(code)
        .filter((s) => s.startsWith('.'))
        .map((s) => resolve(dirname(file), s));
      // Add-on packages use core by its bare name.
      for (const { from, names } of namedImports(code)) {
        if (from !== '@mantine/core') continue;
        for (const n of names) {
          const target = packageIndex('core').get(n);
          if (target) deps.push(target);
        }
      }
    }
    edges.set(file, deps);
    return deps;
  };

  /** Stylesheets reachable from one export's module (memoised per module). */
  const closure = new Map<string, Set<string>>();
  const sheetsFrom = (entry: string): Set<string> => {
    let found = closure.get(entry);
    if (found) return found;
    found = new Set();
    const seen = new Set<string>([entry]);
    const stack = [entry];
    while (stack.length) {
      for (const d of depsOf(stack.pop()!)) {
        if (d.startsWith('css:')) found.add(d.slice(4));
        else if (!seen.has(d)) {
          seen.add(d);
          stack.push(d);
        }
      }
    }
    closure.set(entry, found);
    return found;
  };

  const visit = (entry: string, origin: string) => {
    for (const sheet of sheetsFrom(entry)) {
      sheets.add(sheet);
      (why.get(sheet) ?? why.set(sheet, new Set()).get(sheet)!).add(origin);
    }
  };

  const appFiles = walk(src).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
  for (const f of appFiles) {
    const code = readFileSync(f, 'utf8');
    if (/import\s+\*\s+as\s+\w+\s+from\s+["']@mantine\//.test(code) || /import\s+\w+\s*(,|from)\s*["']?@mantine\//.test(code)) {
      throw new Error(`${relative(web, f)}: import Mantine by name (import { X } from '@mantine/…') so this test can see what's used`);
    }
    for (const { from, names } of namedImports(code)) {
      const m = /^@mantine\/(core|dates|notifications|spotlight)$/.exec(from);
      if (!m) continue;
      for (const n of names) {
        const target = packageIndex(m[1]!).get(n);
        if (!target) throw new Error(`${relative(web, f)}: ${n} isn't exported by ${from}'s index`);
        visit(target, `${n} (${relative(src, f).replace(/\\/g, '/')})`);
      }
    }
  }
  return { sheets, why };
}

/** Mantine's own order: position of each stylesheet's first rule in the full `styles.css`. */
function canonicalOrder(sheets: Iterable<string>): string[] {
  const full = readFileSync(join(pkgDir('core'), 'styles.css'), 'utf8');
  const pos = (sheet: string): number => {
    const m = /^@mantine\/core\/styles\/(.+)\.css$/.exec(sheet);
    if (!m) return Infinity; // add-on packages after core, as Mantine's docs order them
    const css = readFileSync(join(pkgDir('core'), 'styles', `${m[1]}.css`), 'utf8');
    const cls = /\.m_[0-9a-f]{8}/.exec(css)?.[0];
    if (!cls) throw new Error(`${sheet} has no m_ class`);
    const i = full.indexOf(cls);
    if (i < 0) throw new Error(`${cls} (from ${sheet}) isn't in styles.css`);
    return i;
  };
  return [...sheets].map((s) => ({ s, p: pos(s) })).sort((a, b) => a.p - b.p || a.s.localeCompare(b.s)).map((x) => x.s);
}

function importedSheets(): string[] {
  const code = readFileSync(STYLES_FILE, 'utf8');
  return [...code.matchAll(/^import\s+'(@mantine\/[^']+\.css)';/gm)].map((m) => m[1]!);
}

describe('Mantine stylesheets (src/theme/mantineStyles.ts)', () => {
  const needs = analyse();
  const expected = [...BASE, ...canonicalOrder(needs.sheets)];

  test('the analysis sees the components it should', () => {
    // Direct, nested and indirect uses, as a check on the analysis itself.
    for (const s of ['Button', 'Table', 'Menu', 'Input', 'Popover', 'Combobox', 'ModalBase', 'ScrollArea', 'UnstyledButton']) {
      expect(needs.sheets.has(`@mantine/core/styles/${s}.css`)).toBe(true);
    }
    expect(needs.sheets.has('@mantine/spotlight/styles.css')).toBe(true);
  });

  test('every stylesheet the app uses is imported, in order, and nothing else', () => {
    const actual = importedSheets();
    const missing = expected.filter((s) => !actual.includes(s));
    const extra = actual.filter((s) => !expected.includes(s));
    const report = [
      ...missing.map((s) => `  missing: ${s}  ← ${[...(needs.why.get(s) ?? ['base'])].slice(0, 3).join(', ')}`),
      ...extra.map((s) => `  unused:  ${s}`),
    ];
    if (report.length || actual.join('\n') !== expected.join('\n')) {
      throw new Error(
        `src/theme/mantineStyles.ts is out of date:\n${report.join('\n') || '  (order differs)'}\n\n` +
          `Its imports should be:\n${expected.map((s) => `import '${s}';`).join('\n')}\n`,
      );
    }
  });
});
