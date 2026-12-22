#!/usr/bin/env node
/**
 * Upkeep for the third-party file the app pkgs share
 * (packages/lib/pkg-runtime/third-party.js).
 *
 *   pnpm third-party:update   after changing a version in pkg-runtime's
 *                             package.json (or on a Dependabot branch): install,
 *                             rebuild the file and every pkg that ships it, and
 *                             write a changeset for those pkgs.
 *   pnpm third-party:audit    fail if a library in the file has a known
 *                             vulnerability. Only those libraries: the rest of
 *                             the workspace is out of scope here.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = join(ROOT, 'packages/lib/pkg-runtime');
const read = (name) => readFileSync(join(RUNTIME, name), 'utf8');

/** `name -> version` of the libraries in the file, from its generated notices. */
export function bundledVersions(notices) {
  const versions = new Map();
  for (const [, name, version] of notices.matchAll(/^={20,}\n(\S+)@(\S+) \(.+\)\n={20,}$/gm)) {
    versions.set(name, version);
  }
  return versions;
}

/** One line per library that was added, removed or changed version. */
export function describeChanges(before, after) {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names
    .filter((name) => before.get(name) !== after.get(name))
    .map((name) => {
      if (!before.has(name)) return `${name} ${after.get(name)} (new)`;
      if (!after.has(name)) return `${name} (removed)`;
      return `${name} ${before.get(name)} → ${after.get(name)}`;
    });
}

export function renderChangeset(packages, changes) {
  const body =
    changes.length > 0
      ? `Updates the bundled third-party libraries:\n\n${changes.map((c) => `- ${c}`).join('\n')}`
      : 'Rebuilds the bundled third-party libraries. Their versions are unchanged.';
  return `---\n${[...packages].sort().map((p) => `"${p}": patch`).join('\n')}\n---\n\n${body}\n`;
}

/** Advisories from a `pnpm audit --json` report that hit a bundled library at its bundled version. */
export function bundledAdvisories(report, versions) {
  return Object.values(report.advisories ?? {}).filter(
    (a) =>
      versions.has(a.module_name) &&
      a.findings.some((f) => f.version === versions.get(a.module_name)),
  );
}

/** npm names of the pkgs that ship the file. */
function consumerPackages() {
  const { consumers } = JSON.parse(read('runtime.manifest.json'));
  return Object.keys(consumers).map(
    (dir) => JSON.parse(readFileSync(join(ROOT, 'packages/apps', dir, 'package.json'), 'utf8')).name,
  );
}

function update() {
  const pnpm = (...args) => execFileSync('pnpm', args, { cwd: ROOT, stdio: 'inherit' });
  const before = { js: read('third-party.js'), versions: bundledVersions(read('THIRD-PARTY-NOTICES.txt')) };
  const packages = consumerPackages();

  // CI=true makes pnpm refuse to update the lockfile, so say it explicitly.
  pnpm('install', '--no-frozen-lockfile');
  pnpm('--filter', '@ikenga/pkg-runtime', 'build');
  pnpm(...packages.flatMap((name) => ['--filter', name]), 'build');

  if (read('third-party.js') === before.js) {
    console.log('\nthird-party.js did not change, so there is nothing to release.');
    return;
  }
  const changes = describeChanges(before.versions, bundledVersions(read('THIRD-PARTY-NOTICES.txt')));
  const changeset = renderChangeset(packages, changes);
  const id = createHash('sha256').update(read('third-party.js')).digest('hex').slice(0, 8);
  const path = `.changeset/third-party-${id}.md`;
  writeFileSync(join(ROOT, path), changeset);
  console.log(`\nWrote ${path}:\n\n${changeset}`);
  console.log('Next: pnpm check:outside-imports && pnpm test:offline, then commit everything.');
}

function audit() {
  const { stdout } = spawnSync('pnpm', ['audit', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    report = {};
  }
  // `pnpm audit` exits 1 both for findings and for a failed request.
  if (!report.metadata) {
    console.error(`pnpm audit gave no report: ${report.error?.message ?? stdout.slice(0, 300)}`);
    process.exit(2);
  }
  const versions = bundledVersions(read('THIRD-PARTY-NOTICES.txt'));
  const found = bundledAdvisories(report, versions);
  if (found.length === 0) {
    console.log(`✓ No known vulnerabilities in the ${versions.size} bundled libraries.`);
    return;
  }
  // CI logs of a public repository are public: keep the details for a local run.
  if (process.env.CI) {
    console.error('✗ A bundled library needs attention. Run `pnpm third-party:audit` locally for details.');
  } else {
    for (const a of found) {
      console.error(`✗ ${a.module_name} ${versions.get(a.module_name)} (${a.severity}): ${a.title}`);
      console.error(`    fixed in ${a.patched_versions}  ${a.url}`);
    }
  }
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = { update, audit }[process.argv[2]];
  if (!command) {
    console.error('Usage: node scripts/third-party.mjs update|audit');
    process.exit(2);
  }
  command();
}
