#!/usr/bin/env node
/**
 * Fails if a pkg that ships its third-party code (`"thirdParty": "local"` in
 * packages/lib/pkg-runtime/runtime.manifest.json) loads code or styles from
 * another host again.
 *
 *   - JS: bundles dist/app.js in memory and reads the bundler's own import list,
 *     so comments and strings that merely contain a URL don't count.
 *   - HTML, CSS and inline scripts: looks for the tags and rules that load code.
 *
 * An address computed at run time can't be seen here; the offline browser test
 * (`pnpm test:offline`) covers what a page loads when it opens.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = join(ROOT, 'packages/lib/pkg-runtime');
// esbuild is a dependency of pkg-runtime, not of the workspace root.
const { build } = createRequire(join(RUNTIME, 'package.json'))('esbuild');

const OUTSIDE = String.raw`(?:https?:)?//`;
const MARKUP_RULES = [
  ['script tag', new RegExp(String.raw`<script\b[^>]*\bsrc\s*=\s*["']?${OUTSIDE}[^"'\s>]*`, 'gi')],
  ['link tag', new RegExp(String.raw`<link\b[^>]*\bhref\s*=\s*["']?${OUTSIDE}[^"'\s>]*`, 'gi')],
  ['import', new RegExp(String.raw`\bimport\s*\(\s*["'\x60]${OUTSIDE}[^"'\x60]*`, 'g')],
  ['import', new RegExp(String.raw`\bimport\b[^;()]*?["']${OUTSIDE}[^"']*`, 'g')],
  ['CSS @import', new RegExp(String.raw`@import\s+(?:url\(\s*)?["']?${OUTSIDE}[^"')\s;]*`, 'gi')],
  ['CSS url()', new RegExp(String.raw`url\(\s*["']?${OUTSIDE}[^"')\s]*`, 'gi')],
];

/** Outside addresses that HTML or CSS text would load code, styles or fonts from. */
export function findInMarkup(text) {
  const bare = text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return MARKUP_RULES.flatMap(([what, re]) =>
    [...bare.matchAll(re)].map((m) => `${what}: ${m[0].replace(/\s+/g, ' ')}`),
  );
}

/** Imports reachable from `entry` that the bundler could not resolve to a local file. */
export async function findOutsideImports(entry) {
  const { metafile } = await build({
    entryPoints: [entry],
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    logLevel: 'silent',
  });
  return Object.entries(metafile.inputs).flatMap(([file, { imports }]) =>
    // `<runtime>` is esbuild's own helper code, already part of the bundle.
    imports.filter((i) => i.external && i.path !== '<runtime>').map((i) => `${file} imports ${i.path}`),
  );
}

/** Names (under packages/apps) of the pkgs that ship their third-party code. */
export function localThirdPartyPkgs() {
  const { consumers } = JSON.parse(readFileSync(join(RUNTIME, 'runtime.manifest.json'), 'utf8'));
  return Object.keys(consumers).filter((name) => consumers[name].thirdParty === 'local');
}

export async function checkPkg(dist) {
  const problems = await findOutsideImports(join(dist, 'app.js'));
  for (const file of readdirSync(dist, { recursive: true })) {
    if (!['.html', '.css'].includes(extname(file))) continue;
    const path = join(dist, file);
    problems.push(...findInMarkup(readFileSync(path, 'utf8')).map((p) => `${relative(ROOT, path)} ${p}`));
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = false;
  for (const name of localThirdPartyPkgs()) {
    const problems = await checkPkg(join(ROOT, 'packages/apps', name, 'dist'));
    if (problems.length === 0) {
      console.log(`✓ ${name}: loads no code from outside the package`);
      continue;
    }
    failed = true;
    console.error(`✗ ${name}:`);
    for (const p of problems) console.error(`    ${p}`);
  }
  if (failed) {
    console.error('\nBundle the library through packages/lib/pkg-runtime/third-party.entry.js instead.');
    process.exit(1);
  }
}
