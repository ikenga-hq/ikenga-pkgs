import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bundledAdvisories, bundledVersions, describeChanges, renderChangeset } from './third-party.mjs';

const RUNTIME = new URL('../packages/lib/pkg-runtime/', import.meta.url);

test('reads the versions out of the real notices file', () => {
  const versions = bundledVersions(readFileSync(new URL('THIRD-PARTY-NOTICES.txt', RUNTIME), 'utf8'));
  const { devDependencies } = JSON.parse(readFileSync(new URL('package.json', RUNTIME), 'utf8'));
  for (const name of ['react', 'react-dom', 'htm', '@tanstack/react-query', '@modelcontextprotocol/ext-apps']) {
    assert.equal(versions.get(name), devDependencies[name], name);
  }
  assert.ok(versions.has('scheduler'), 'transitive libraries count too');
  assert.ok(!versions.has('esbuild'), 'build tools are not in the file');
});

test('describes changed, new and removed libraries', () => {
  const before = new Map([['a', '1.0.0'], ['b', '1.0.0'], ['same', '1.0.0']]);
  const after = new Map([['a', '1.0.1'], ['c', '2.0.0'], ['same', '1.0.0']]);
  assert.deepEqual(describeChanges(before, after), ['a 1.0.0 → 1.0.1', 'b (removed)', 'c 2.0.0 (new)']);
});

test('renders a changeset for every package', () => {
  assert.equal(
    renderChangeset(['@x/b', '@x/a'], ['a 1.0.0 → 1.0.1']),
    '---\n"@x/a": patch\n"@x/b": patch\n---\n\nUpdates the bundled third-party libraries:\n\n- a 1.0.0 → 1.0.1\n',
  );
  assert.match(renderChangeset(['@x/a'], []), /versions are unchanged/);
});

test('keeps only advisories for a bundled library at its bundled version', () => {
  const advisory = (module_name, version) => ({ module_name, findings: [{ version }] });
  const report = {
    advisories: {
      1: advisory('a', '1.0.0'),
      2: advisory('a', '0.9.0'), // another copy in the workspace
      3: advisory('unrelated', '1.0.0'),
    },
  };
  assert.deepEqual(bundledAdvisories(report, new Map([['a', '1.0.0']])), [report.advisories[1]]);
});
