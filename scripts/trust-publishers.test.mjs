import { test } from 'node:test';
import assert from 'node:assert/strict';
import { published } from './trust-publishers.mjs';

test('only what release.yml sends to npm', () => {
  const files = {
    '.changeset/config.json': { ignore: ['@ikenga/own-way'] },
    'packages/a/package.json': { name: '@ikenga/a', version: '1.0.1' },
    'packages/a/ui/package.json': { name: 'a-ui', version: '0.0.0', private: true },
    'packages/b/package.json': { name: '@ikenga/own-way', version: '1.0.0' },
    'packages/c/src/index.ts': null,
  };
  const git = (cmd, ...args) =>
    cmd === 'ls-tree'
      ? Object.keys(files).filter((f) => f.startsWith('packages/')).join('\n')
      : JSON.stringify(files[args[0].replace('main:', '')]);
  assert.deepEqual(published('main', git), [{ name: '@ikenga/a', version: '1.0.1' }]);
});
