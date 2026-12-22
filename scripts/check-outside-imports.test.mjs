import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkPkg, findInMarkup, runtimePkgs } from './check-outside-imports.mjs';

function dist(files) {
  const dir = mkdtempSync(join(tmpdir(), 'outside-imports-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

test('reports static, re-exported and dynamic outside imports, also in nested modules', async () => {
  const dir = dist({
    'app.js': "import './a.js'; import x from 'https://cdn.example/x.js'; console.log(x);",
    'a.js': "export * from 'https://cdn.example/y.js'; import('https://cdn.example/z.js');",
  });
  try {
    const problems = (await checkPkg(dir)).join('\n');
    for (const name of ['x.js', 'y.js', 'z.js']) assert.match(problems, new RegExp(`cdn\\.example/${name}`));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('ignores URLs in comments and strings', async () => {
  const dir = dist({
    'app.js': "// import 'https://cdn.example/x.js'\nconsole.log('https://example.com/a.js');",
    'index.html': '<!-- <script src="https://cdn.example/x.js"></script> --><a href="https://example.com">x</a>',
  });
  try {
    assert.deepEqual(await checkPkg(dir), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('finds outside code, styles and fonts in HTML and CSS', () => {
  for (const text of [
    '<script type="module" src="https://cdn.example/x.js"></script>',
    '<script src=//cdn.example/x.js></script>',
    '<link rel="stylesheet" href="https://fonts.example/css">',
    "<script type=\"module\">import x from 'https://cdn.example/x.js'</script>",
    "<script>await import('https://cdn.example/x.js')</script>",
    "@import url('https://fonts.example/css');",
    "@font-face { src: url(https://fonts.example/a.woff2) }",
  ]) {
    assert.ok(findInMarkup(text).length > 0, text);
  }
  assert.deepEqual(findInMarkup("<script>await import(new URL('app.js', document.baseURI).href)</script>"), []);
  assert.deepEqual(findInMarkup('a { background: url(data:image/png;base64,AA) }'), []);
});

test('covers every app whose build vendors the shared runtime', () => {
  const apps = new URL('../packages/apps/', import.meta.url);
  const vendoring = readdirSync(apps).filter((name) => {
    const script = new URL(`${name}/scripts/build.mjs`, apps);
    return existsSync(script) && readFileSync(script, 'utf8').includes('vendorRuntime(');
  });
  assert.ok(vendoring.length > 0);
  assert.deepEqual(runtimePkgs().sort(), vendoring.sort());
});
