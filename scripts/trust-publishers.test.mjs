import { test } from 'node:test';
import assert from 'node:assert/strict';
import { published } from './trust-publishers.mjs';

test('what release.yml sends to npm, and what has its own workflow when asked for', () => {
  const files = {
    '.changeset/config.json': { ignore: ['@ikenga/own-way', '@ikenga/pkg-browser'] },
    'packages/a/package.json': { name: '@ikenga/a', version: '1.0.1' },
    'packages/a/ui/package.json': { name: 'a-ui', version: '0.0.0', private: true },
    'packages/b/package.json': { name: '@ikenga/own-way', version: '1.0.0' },
    'packages/c/src/index.ts': null,
    'packages/d/package.json': { name: '@ikenga/pkg-browser', version: '0.1.1' },
  };
  const git = (cmd, ...args) =>
    cmd === 'ls-tree'
      ? Object.keys(files).filter((f) => f.startsWith('packages/')).join('\n')
      : JSON.stringify(files[args[0].replace('main:', '')]);
  const a = { name: '@ikenga/a', version: '1.0.1' };
  const browser = { name: '@ikenga/pkg-browser', version: '0.1.1' };
  assert.deepEqual(published('main', { run: git }), [a]);
  assert.deepEqual(published('main', { run: git, own: true }), [a, browser]);
});
