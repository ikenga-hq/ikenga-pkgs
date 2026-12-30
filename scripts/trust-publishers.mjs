#!/usr/bin/env node
/**
 * Let npm trust this repo's release workflow, package by package (npm "trusted
 * publishing": no token). See README, "Publishing".
 *
 *   node scripts/trust-publishers.mjs                 # what the open version PR will publish
 *   node scripts/trust-publishers.mjs @ikenga/pkg-x   # these packages
 *   node scripts/trust-publishers.mjs --status        # how each package was last published
 *
 * A package that has a workflow of its own is named, before that workflow is run.
 *
 * Run it on your own computer, signed in with `npm login`: npm asks for your
 * two-factor code, once if you choose to skip it for five minutes. npm drops an
 * entry whose package isn't published within two days, so run it right before
 * merging the version PR and not for everything at once.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const NPM = 'npm@11.21.3'; // `npm trust` needs 11.15
const REPO = 'ikenga-hq/ikenga-pkgs';
const VERSION_PR = 'changeset-release/main';
/** Published by a workflow of their own instead of release.yml. */
const OWN_WORKFLOW = { '@ikenga/pkg-browser': 'publish-browser.yml' };
const REGISTRY = process.env.npm_config_registry ?? 'https://registry.npmjs.org/';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

/** The packages of `ref` that go to npm, `own` ones only when asked for. */
export function published(ref, { own = false, run = git } = {}) {
  const files = run('ls-tree', '-r', '--name-only', ref, 'packages').split('\n');
  const ignored = new Set(JSON.parse(run('show', `${ref}:.changeset/config.json`)).ignore);
  return files
    .filter((f) => f.endsWith('/package.json'))
    .map((f) => JSON.parse(run('show', `${ref}:${f}`)))
    .filter((p) => p.name && !p.private)
    .filter((p) => (p.name in OWN_WORKFLOW ? own : !ignored.has(p.name)))
    .map(({ name, version }) => ({ name, version }));
}

/** npm's record of one version; null when there is none. */
async function onNpm(name, version) {
  const r = await fetch(new URL(`${name.replace('/', '%2f')}/${version}`, REGISTRY));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`npm answered ${r.status} for ${name}`);
  return r.json();
}

async function status() {
  git('fetch', '-q', 'origin', 'main');
  const all = published('FETCH_HEAD', { own: true });
  const records = await Promise.all(all.map((p) => onNpm(p.name, p.version)));
  const how = (r) => (!r ? 'not on npm' : r._npmUser?.trustedPublisher ? 'trusted' : 'token');
  all.forEach((p, i) => console.log(`${how(records[i]).padEnd(11)} ${p.name}@${p.version}`));
  const left = records.filter((r) => how(r) !== 'trusted').length;
  console.log(left ? `\n${left} of ${all.length} still to move.` : '\nAll moved: NPM_TOKEN can go.');
}

async function waiting() {
  if (!git('ls-remote', '--heads', 'origin', VERSION_PR)) return [];
  git('fetch', '-q', 'origin', VERSION_PR);
  const all = published('FETCH_HEAD');
  const records = await Promise.all(all.map((p) => onNpm(p.name, p.version)));
  return all.filter((_, i) => !records[i]).map((p) => p.name);
}

async function main(args) {
  if (args.includes('--status')) return status();
  const names = args.length ? args : await waiting();
  if (!names.length) return console.log('No version PR with anything to publish.');
  const workflow = (name) => OWN_WORKFLOW[name] ?? 'release.yml';
  const list = names.map((n) => `${n} (${workflow(n)})`).join('\n  ');
  console.log(`Letting npm trust ${REPO} for:\n  ${list}\n`);
  const failed = [];
  for (const [i, name] of names.entries()) {
    if (i) await sleep(2000); // as npm advises
    const trust = ['trust', 'github', name, '--repo', REPO, '--file', workflow(name)];
    const r = spawnSync('npx', ['-y', NPM, ...trust, '--allow-publish', '--yes'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (r.status !== 0) failed.push(name);
  }
  console.log(`\n${names.length - failed.length} of ${names.length} set.`);
  if (!failed.length) return;
  console.log(`Not set: ${failed.join(', ')}
A package that has an entry already refuses a second one. If its last publish was
"trusted" (--status), leave it. Otherwise remove the old entry and run this again:
  npx ${NPM} trust list <package>
  npx ${NPM} trust revoke <package> --id=<id>`);
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
