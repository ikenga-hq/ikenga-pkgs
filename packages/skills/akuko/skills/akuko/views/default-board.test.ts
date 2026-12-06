// WP-07b: the shipped default board (views/default-board.html, D-01 "script desk").
//
// - provenance: the file's conformance hash (viewHash: ignores the project block) is the one recorded on views/conformed.json,
//   so any edit forces a re-record and a version bump (R-12);
// - the file passes scripts/check-view.mjs and inlines the canonical decision writer;
// - readability: contrast >= 4.5:1 for body text, money and "your move" in both themes;
// - live data: on claude.ai the page re-reads the artifact database, as a served file
//   it re-reads akuko.json, and a decision folded in later is not counted twice;
// - Ikenga: a remounted pane re-posts its stored decisions and never posts an empty list.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isConformedHtml, parseConformedFile, viewHash } from '../decisions/conformed.ts';
import { foldDecisions } from '../decisions/fold.ts';
import { gateStatuses, signGate } from '../decisions/gates.ts';
import type { AkukoProject, Decision } from '../schema/akuko-project.ts';
import { bigProject, PART_SIZES } from './__fixtures__/big-project.ts';
import { flagProject } from '../scripts/check-view/expected.mjs';

const SKILL = fileURLToPath(new URL('..', import.meta.url));
const HTML = readFileSync(join(SKILL, 'views', 'default-board.html'), 'utf8');
const CONFORMED = parseConformedFile(JSON.parse(readFileSync(join(SKILL, 'views', 'conformed.json'), 'utf8')));
const FIXTURE = JSON.parse(readFileSync(join(SKILL, 'fixtures', 'the-beating', 'akuko.json'), 'utf8')) as Project;

interface Shot { id: string; status: string; stage: string; comments: unknown[] }
interface Project { shots: Shot[]; pending_spend: { id: string; status: string; stage: string; estimate: number }[]; decisions: unknown[]; project: { slug: string }; [k: string]: unknown }
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('default board: provenance', () => {
  it('its sha256 is the one recorded on views/conformed.json (edit the page, bump the version, re-record)', () => {
    const manifest = JSON.parse(/<script type="application\/json" id="akuko-view">([\s\S]*?)<\/script>/.exec(HTML)?.[1] ?? '{}') as { id: string; version: string };
    assert.equal(manifest.id, 'default-board');
    const view = `${manifest.id}@${manifest.version}`;
    const entry = CONFORMED.views.find((v) => v.view === view);
    assert.ok(entry, `${view} is not on views/conformed.json: run node scripts/check-view.mjs views/default-board.html --ship views/conformed.json`);
    assert.equal(entry.sha256, viewHash(HTML), `views/default-board.html changed since ${view} was recorded: bump "version" in its akuko-view manifest and record it again`);
    assert.match(entry.checker ?? '', /^check-view@\d+$/);
    assert.ok(isConformedHtml(CONFORMED, view, HTML));
  });

  it('inlines the canonical decision writer (v3: writes `flag`) verbatim', () => {
    const canonical = readFileSync(join(SKILL, 'scripts', 'check-view', 'decision-writer.js'), 'utf8').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    assert.ok(canonical.startsWith('/* akuko-decision-writer v3 —'));
    assert.ok(canonical.includes('if (outbox.length) toIkenga();'));
    assert.ok(canonical.includes('d.flag = f.flag;'));
    assert.ok(HTML.includes(`<script>\n${canonical}\n</script>`), 'the page does not contain the canonical decision writer block');
  });

  it('passes check-view', { timeout: 540_000 }, async () => {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [join(SKILL, 'scripts', 'check-view.mjs'), join(SKILL, 'views', 'default-board.html'), '--json'], { cwd: SKILL, timeout: 520_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
        if (err && typeof (err as { code?: unknown }).code !== 'number') return reject(err);
        resolve(stdout);
      });
    });
    const [r] = JSON.parse(out) as { ok: boolean; failures: { rule: string; code: string; message: string }[]; decisions_checked: number; batches_checked: number; flags_checked: number }[];
    assert.ok(r);
    assert.deepEqual(r.failures, []);
    assert.ok(r.ok);
    assert.ok(r.decisions_checked >= 8);
    assert.ok(r.batches_checked >= 2, 'check-view confirmed, then undid, a bible batch and a part batch on the board');
    assert.ok(r.flags_checked >= 2, 'check-view dismissed, and sent back with, flags on shots and on bible images');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Contrast, computed from the page's own tokens
// ─────────────────────────────────────────────────────────────────────────

function tokens(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--ak-([a-z0-9-]+):\s*([^;]+);/g)) out[m[1] as string] = (m[2] as string).trim();
  return out;
}
function rgbOf(name: string, t: Record<string, string>): [number, number, number] {
  let v = t[name];
  for (let i = 0; i < 5 && v && v.startsWith('var('); i++) v = t[/var\(--ak-([a-z0-9-]+)\)/.exec(v)?.[1] ?? ''];
  const m = /^hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/.exec(v ?? '');
  if (!m) throw new Error(`token --ak-${name} is not an hsl() colour: ${v}`);
  const h = Number(m[1]), s = Number(m[2]) / 100, l = Number(m[3]) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}
const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (rgb: [number, number, number]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
export function contrast(fg: string, bg: string, t: Record<string, string>): number {
  const a = luminance(rgbOf(fg, t)), b = luminance(rgbOf(bg, t));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
const SURFACES = ['bg-base', 'bg-surface', 'bg-raised', 'bg-sunken'];
/** [what, text token, background token] */
function pairs(theme: 'dark' | 'light'): [string, string, string][] {
  const money = theme === 'dark' ? ['bg-raised', 'bg-surface', 'bg-base'] : ['achievement-soft'];
  return [
    ...SURFACES.map((s): [string, string, string] => [`body text on ${s}`, 'fg', s]),
    ...SURFACES.map((s): [string, string, string] => [`muted text on ${s}`, 'fg-muted', s]),
    ['"your move" line on the header', 'attn-fg', 'bg-surface'],
    ['"your move" detail on the header', 'fg-muted', 'bg-surface'],
    ...money.map((s): [string, string, string] => [`money on ${s}`, 'money-fg', s]),
    ['text on pending-review chips and the warning bar', 'fg', 'achievement-soft'],
    ['text on needs-rework chips', 'fg', 'danger-soft'],
    ['text on the selected shot', 'fg', 'primary-soft'],
    ['muted text on the selected shot', 'fg-muted', 'primary-soft'],
    ['primary buttons and the selected tag', 'primary-fg', 'primary'],
    ['danger buttons', 'danger-fg', 'danger'],
  ];
}
function themeTokens(): Record<'dark' | 'light', Record<string, string>> {
  const dark = /:root, :root\[data-akuko-mode="dark"\] \{([^}]*)\}/.exec(HTML)?.[1];
  const light = /:root\[data-akuko-mode="light"\] \{([^}]*)\}/.exec(HTML)?.[1];
  assert.ok(dark && light, 'the page defines --ak-* tokens for both themes');
  return { dark: tokens(dark), light: tokens(light) };
}

describe('default board: readability in both themes', () => {
  const T = themeTokens();
  for (const theme of ['dark', 'light'] as const) {
    it(`${theme}: every text pair is at least 4.5:1`, () => {
      for (const [what, fg, bg] of pairs(theme)) {
        const t = { ...T.dark, ...T[theme] }; // the light block only overrides what it must
        const c = contrast(fg, bg, t);
        assert.ok(c >= 4.5, `${theme}: ${what} is ${c.toFixed(2)}:1 (--ak-${fg} on --ak-${bg})`);
      }
    });
  }
  it('the page never relies on a host-injected palette: no bare --bg-* / --fg tokens', () => {
    assert.ok(!/var\(--(bg|fg|primary|border|danger|achievement)[a-z-]*\)/.test(HTML), 'uses a token name the Ikenga viewer also injects');
    assert.ok(!/data-mode=/.test(HTML.replace(/getAttribute\('data-mode'\)|attributeFilter: \['data-mode'\]/g, '')), 'themes on the host-owned data-mode attribute');
  });
  it('body text is 14px or larger', () => {
    assert.match(HTML, /body \{[^}]*font: 400 14px\/1\.55/);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// The page running (jsdom)
// ─────────────────────────────────────────────────────────────────────────

interface El { hidden: boolean; textContent: string | null }
interface Page { w: any; d: any; posts: any[]; writes: { kind: string; path: string; data: any }[]; intervals: (() => void)[]; tick: (ms?: number) => Promise<void>; fire: () => Promise<void>; text: (sel: string) => string; num: (field: string) => number; close: () => void }
interface Opts { sample?: boolean; project?: Project; host?: 'A' | 'B' | 'C'; db?: FakeDb; fetch?: () => Promise<unknown>; blockStorage?: boolean; outbox?: unknown[]; url?: string }
interface FakeDb { project: unknown; rows: unknown[]; projListeners: ((s: unknown) => void)[]; rowListeners: ((s: unknown) => void)[] }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function newDb(project: Project, rows: unknown[] = []): FakeDb {
  return { project, rows, projListeners: [], rowListeners: [] };
}
const projSnap = (db: FakeDb) => ({ exists: true, data: () => clone(db.project) });
const rowsSnap = (db: FakeDb) => ({ docs: db.rows.map((r) => ({ id: (r as { id: string }).id, data: () => clone(r) })), forEach(fn: (d: unknown) => void) { this.docs.forEach(fn); } });

async function boot(o: Opts = {}): Promise<Page> {
  const { JSDOM } = (await import('jsdom' as string)) as { JSDOM: new (html: string, opts: unknown) => { window: any } };
  const project = o.project ?? FIXTURE;
  const html = o.sample ? HTML : HTML.replace(/(<script type="application\/json" id="akuko-project">)[\s\S]*?(<\/script>)/, (_m, a: string, b: string) => `${a}${JSON.stringify(project).replace(/</g, '\\u003c')}${b}`);
  const posts: any[] = [], writes: Page['writes'] = [], intervals: (() => void)[] = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: o.url ?? 'https://board.test/views/default-board.html',
    beforeParse(w: any) {
      w.Element.prototype.scrollIntoView = function () {};
      w.scrollTo = () => {};
      w.matchMedia = (q: string) => ({ matches: !/max-width:\s*760px|prefers-reduced-motion:\s*reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
      w.setInterval = (fn: () => void) => { intervals.push(fn); return intervals.length; };
      w.postMessage = (m: unknown) => { posts.push(JSON.parse(JSON.stringify(m))); };
      Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
      if (o.blockStorage) { const boom = () => { throw new Error('blocked'); }; w.Storage.prototype.getItem = boom; w.Storage.prototype.setItem = boom; w.Storage.prototype.removeItem = boom; }
      else if (o.outbox) w.localStorage.setItem(`akuko-outbox:${project.project.slug}`, JSON.stringify(o.outbox));
      if (o.host === 'C') w.__ikenga_host__ = { kind: 'ikenga', user: null };
      if (o.fetch) w.fetch = o.fetch;
      if (o.host === 'A') {
        const db = o.db as FakeDb;
        const api = {
          doc: (path: string) => ({
            get: async () => projSnap(db),
            onSnapshot: (fn: (s: unknown) => void) => { db.projListeners.push(fn); fn(projSnap(db)); return () => {}; },
            set: (data: unknown) => { writes.push({ kind: 'doc', path, data }); return Promise.resolve(); },
            update: (data: unknown) => { writes.push({ kind: 'doc', path, data }); return Promise.resolve(); },
          }),
          collection: (c: string) => ({
            get: async () => rowsSnap(db),
            onSnapshot: (fn: (s: unknown) => void) => { db.rowListeners.push(fn); fn(rowsSnap(db)); return () => {}; },
            doc: (id: string) => ({ set: (data: unknown) => { writes.push({ kind: 'row', path: `${c}/${id}`, data }); return Promise.resolve(); } }),
          }),
        };
        w.claude = { use: async (n: string) => (n === 'db' ? api : n === 'user' ? { id: async () => 'u_me' } : null) };
      }
    },
  });
  const w = dom.window;
  const d = w.document;
  const page: Page = {
    w, d, posts, writes, intervals,
    tick: async (ms = 60) => { await sleep(ms); await new Promise<void>((r) => w.requestAnimationFrame(() => r())); await sleep(20); },
    fire: async () => { for (const fn of intervals.slice()) fn(); await page.tick(); },
    text: (sel) => (d.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    num: (field) => Number(d.querySelector(`[data-akuko-view="your-move"] [data-akuko-field="${field}"]`)?.textContent ?? 0),
    close: () => w.close(),
  };
  await page.tick(150);
  return page;
}
const statusOf = (p: Page, unit: string) => p.d.querySelector(`[data-akuko-field="shot"][data-akuko-unit="${unit}"] [data-akuko-field="status"]`)?.getAttribute('data-akuko-status');
const click = (p: Page, sel: string) => { const el = p.d.querySelector(sel); assert.ok(el, `no ${sel}`); el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, view: p.w })); };
const decision = (n: number, f: Record<string, unknown>) => ({ id: uuid(n), by: 'u_other', at: `2026-11-08T10:0${n}:00Z`, view: 'default-board@0.1', stage: 'sketch', ...f });

describe('default board: live data, never republished', () => {
  it('claude.ai: re-reads the project and other reviewers\' decisions from the artifact database', async () => {
    const db = newDb(clone(FIXTURE));
    const p = await boot({ host: 'A', db });
    assert.equal(p.num('waiting-shots'), 2);
    assert.match(p.text('#src-note'), /Live from this board’s database/);
    // the agent saves a newer project (a different shot approved)
    const next = clone(FIXTURE);
    (next.shots.find((s) => s.id === 'sc4_sh2') as Shot).status = 'approved';
    db.project = next;
    db.projListeners.forEach((fn) => fn(projSnap(db)));
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    assert.equal(statusOf(p, 'sc4_sh2'), 'approved');
    // another reviewer approves the other shot: shown at once, as a preview of what akuko will fold in
    db.rows = [decision(1, { action: 'approve', unit: 'sc2_sh4' })];
    db.rowListeners.forEach((fn) => fn(rowsSnap(db)));
    await p.tick();
    assert.equal(statusOf(p, 'sc2_sh4'), 'approved');
    assert.equal(p.num('waiting-shots'), 0);
    // ...and the poll finds the same rows without a snapshot event
    db.rows = [...db.rows, decision(2, { action: 'approve-spend', unit: 'job_kf_sc1', stage: 'keyframes', text: 'approve 0.36 USD' })];
    await p.fire();
    assert.equal(p.num('waiting-spend'), 0);
    assert.match(p.text('#p-spend [data-akuko-field="job"]'), /Approved/);
    // the page only ever reads the project; it wrote nothing to the database
    assert.deepEqual(p.writes, []);
    p.close();
  });

  it('a decision akuko has folded in is not counted twice', async () => {
    const db = newDb(clone(FIXTURE));
    const p = await boot({ host: 'A', db });
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    assert.equal(p.writes.filter((x) => x.kind === 'row').length, 1, 'one row per decision, written to decisions/<id>');
    const mine = p.writes[0]?.data as { id: string };
    // akuko folds it: the project now holds the decision and the approved status
    const folded = clone(FIXTURE);
    (folded.shots.find((s) => s.id === 'sc2_sh4') as Shot).status = 'approved';
    folded.decisions = [p.writes[0]?.data];
    db.project = folded;
    db.rows = [mine];
    db.projListeners.forEach((fn) => fn(projSnap(db)));
    db.rowListeners.forEach((fn) => fn(rowsSnap(db)));
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    assert.equal(statusOf(p, 'sc2_sh4'), 'approved');
    p.close();
  });

  it('a local or served file: reads akuko.json on a timer', async () => {
    let current = clone(FIXTURE);
    const p = await boot({ host: 'B', fetch: async () => ({ ok: true, json: async () => clone(current) }) });
    assert.match(p.text('#src-note'), /Live from akuko\.json/);
    assert.equal(p.num('waiting-shots'), 2);
    current = clone(FIXTURE);
    (current.shots.find((s) => s.id === 'sc2_sh4') as Shot).status = 'approved';
    await p.fire();
    assert.equal(p.num('waiting-shots'), 1);
    p.close();
  });

  it('a file opened from disk says it is a snapshot and offers to load akuko.json', async () => {
    const p = await boot({ host: 'B', url: 'file:///C:/film/the-beating/views/default-board.html' });
    assert.match(p.text('#src-note'), /Snapshot/);
    assert.match(p.text('#foot'), /Load akuko\.json/);
    p.close();
  });

  it('a project for another film is ignored', async () => {
    const other = clone(FIXTURE);
    other.project.slug = 'another-film';
    const p = await boot({ host: 'B', fetch: async () => ({ ok: true, json: async () => other }) });
    assert.equal(p.num('waiting-shots'), 2);
    p.close();
  });
});

describe('default board: the file as shipped', () => {
  it('opens offline on a labelled sample, and its decision controls do nothing', async () => {
    const p = await boot({ host: 'B', sample: true, url: 'file:///C:/film/views/default-board.html' });
    assert.equal((p.d.querySelector('#sample-bar') as El).hidden, false);
    assert.match(p.text('#sample-bar'), /Sample project: The Beating/);
    assert.equal(p.num('waiting-shots'), 2);
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    click(p, '#p-spend [data-akuko-action="approve-spend"]');
    await p.tick();
    assert.deepEqual(Array.from(p.w.akukoDecisions.all()), []);
    const controls: { getAttribute(n: string): string | null }[] = Array.from(p.d.querySelectorAll('[data-akuko-action]'));
    assert.ok(controls.length > 5);
    assert.ok(controls.every((c) => c.getAttribute('aria-disabled') === 'true'), 'every decision control is aria-disabled in sample mode');
    assert.match(p.text('.sample-msg'), /This is a sample project/, 'the message shows next to the clicked control');
    assert.doesNotMatch(p.text('#foot'), /saved in this browser/);
    p.close();
  });

  it('a real project replaces the sample, whatever film it is', async () => {
    const mine = clone(FIXTURE);
    mine.project.slug = 'my-film';
    const p = await boot({ host: 'B', sample: true, fetch: async () => ({ ok: true, json: async () => mine }) });
    assert.equal((p.d.querySelector('#sample-bar') as El).hidden, true);
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    p.close();
  });
});

describe('default board: the sticky spend bar', () => {
  it('whenever it offers Approve spend, it also shows the estimate, spent, cap and left if you approve', async () => {
    const p = await boot({ host: 'B' });
    const bar = p.text('#rail-pin');
    assert.ok(p.d.querySelector('#rail-pin [data-akuko-action="approve-spend"]'));
    for (const want of ['estimate $0.36', '$0.84 spent', '$15.00 cap', '$13.80 left if you approve']) assert.ok(bar.includes(want), `the bar lacks "${want}": ${bar}`);
    p.close();
  });
});

describe('default board: decisions and hosts', () => {
  it('approve, then undo, writes two decisions and the second names the first', async () => {
    const p = await boot({ host: 'B' });
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    click(p, '[data-akuko-action="undo"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(p.num('waiting-shots'), 2);
    const all = p.w.akukoDecisions.all() as { action: string; id: string; undoes?: string; unit: string }[];
    assert.deepEqual(Array.from(all.map((d) => d.action)), ['approve', 'undo']);
    assert.equal(all[1]?.undoes, all[0]?.id);
    p.close();
  });

  it('approve spend binds the amount shown, and declining writes no approval', async () => {
    const p = await boot({ host: 'B' });
    click(p, '#p-spend [data-akuko-action="approve-spend"]');
    await p.tick();
    const [d] = p.w.akukoDecisions.all() as { action: string; text: string }[];
    assert.equal(d?.action, 'approve-spend');
    assert.equal(d?.text, 'approve 0.36 USD');
    assert.equal(p.num('waiting-spend'), 0);
    p.close();
  });

  it('Ikenga: a remounted pane re-posts what it stored, and never posts an empty list', async () => {
    const first = await boot({ host: 'C' });
    assert.deepEqual(first.posts, [], 'nothing stored, nothing posted (it would wipe the stored decision)');
    first.close();
    const stored = [decision(3, { action: 'approve', unit: 'sc2_sh4', by: 'you' })];
    const again = await boot({ host: 'C', outbox: stored });
    assert.equal(again.posts.length, 1);
    assert.equal(again.posts[0].payload.key, 'akuko.decisions');
    assert.equal(again.posts[0].payload.value.length, 1);
    assert.equal(statusOf(again, 'sc2_sh4'), 'approved', 'the stored decision still shows after the remount');
    again.close();
  });

  it('Ikenga: follows the host theme until the person picks one, and never uses the host-owned palette names', async () => {
    const p = await boot({ host: 'C' });
    assert.equal(p.d.documentElement.getAttribute('data-akuko-mode'), 'dark');
    p.d.documentElement.setAttribute('data-mode', 'light'); // what the Ikenga bridge does when the shell theme changes
    await p.tick();
    assert.equal(p.d.documentElement.getAttribute('data-akuko-mode'), 'light');
    click(p, '#mode-btn');
    await p.tick();
    assert.equal(p.d.documentElement.getAttribute('data-akuko-mode'), 'dark');
    p.d.documentElement.setAttribute('data-mode', 'light');
    await p.tick();
    assert.equal(p.d.documentElement.getAttribute('data-akuko-mode'), 'dark', "a person's choice wins over the host");
    p.close();
  });

  it('blocked storage is said out loud, at the top of the page', async () => {
    const p = await boot({ host: 'B', blockStorage: true });
    const bar = p.d.querySelector('#store-warn') as El;
    assert.equal(bar.hidden, false);
    assert.match(bar.textContent ?? '', /blocks storage/);
    assert.match(p.text('#save-note'), /Not saved/);
    p.close();
  });

  it('a decision made while storage is blocked is still kept for this page and can be copied', async () => {
    const p = await boot({ host: 'B', blockStorage: true });
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(p.num('waiting-shots'), 1);
    assert.ok(p.d.querySelector('[data-akuko-export]'));
    p.close();
  });
});

describe('default board: pipeline strip (A-9)', () => {
  it('every stage is either a working button or plainly idle with a reason', async () => {
    const p = await boot({ host: 'B' });
    const stages = Array.from(p.d.querySelectorAll('#stages > li.stage')) as any[];
    assert.equal(stages.length, 9);
    for (const li of stages) {
      const id = li.getAttribute('data-akuko-stage');
      const btn = li.querySelector('button.stage-in');
      const idle = li.querySelector('div.stage-in.stage-idle');
      assert.ok(Boolean(btn) !== Boolean(idle), `${id}: exactly one of button or idle cell`);
      if (idle) {
        assert.ok((idle.getAttribute('title') ?? '').length > 0, `${id}: idle cell says why`);
        assert.ok(!idle.hasAttribute('tabindex') && !idle.hasAttribute('role') && !idle.hasAttribute('data-act'), `${id}: idle cell is not interactive`);
      }
    }
    const kind = (id: string) => (p.d.querySelector(`[data-akuko-stage="${id}"] .stage-in`) as any).tagName;
    // approved intake and breakdown, the sketch stage, the bible and the stage with spend all have a section to open
    for (const id of ['intake', 'breakdown', 'sketch', 'bible', 'keyframes']) assert.equal(kind(id), 'BUTTON', id);
    // locked stages do nothing and say what unlocks them
    assert.equal(kind('motion'), 'DIV');
    assert.equal(p.d.querySelector('[data-akuko-stage="motion"] .stage-in').getAttribute('title'), 'Locked: approve Key frames first');
    assert.equal(p.d.querySelector('[data-akuko-stage="export"] .stage-in').getAttribute('title'), 'Locked: approve Assemble first');
    p.close();
  });

  it('intake opens the script and breakdown opens the shots', async () => {
    const p = await boot({ host: 'B' });
    const asked: string[] = [];
    for (const id of ['script', 'shots']) { const h = p.d.getElementById(`h-${id}`); h.scrollIntoView = () => { asked.push(id); }; h.getBoundingClientRect = () => ({ top: -500, bottom: -400 }); }
    click(p, '[data-akuko-stage="intake"] button.stage-in');
    await p.tick();
    click(p, '[data-akuko-stage="breakdown"] button.stage-in');
    await p.tick();
    assert.deepEqual(asked, ['script', 'shots']);
    p.close();
  });
});

describe('default board: copy decisions (A-4)', () => {
  const clip = (p: Page) => { const got: string[] = []; p.w.navigator.clipboard.writeText = async (t: string) => { got.push(t); }; return got; };
  const toast = (p: Page) => p.d.querySelector('#toast') as El;
  const mine = { id: uuid(7), action: 'approve', unit: 'sc2_sh4', stage: 'sketch', by: 'you', at: '2026-11-08T10:07:00Z', view: 'default-board@0.1' };

  it('says it copied, how many, and keeps the live region', async () => {
    const p = await boot({ host: 'B' });
    const got = clip(p);
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.match(p.text('[data-akuko-export]'), /\(1\)/);
    click(p, '[data-akuko-export]');
    await p.tick();
    assert.equal(got.length, 1);
    assert.equal(got[0]?.trim().split('\n').length, 1);
    assert.equal(toast(p).hidden, false);
    assert.match(toast(p).textContent ?? '', /^Copied 1 decision\./);
    assert.match(p.text('#announce'), /Copied 1 decision/);
    p.close();
  });

  it('leaves out decisions the project already has, and never drops one it does not', async () => {
    const fresh = { id: uuid(8), action: 'note', unit: 'sc4_sh2', stage: 'sketch', text: 'closer', by: 'you', at: '2026-11-08T10:08:00Z', view: 'default-board@0.1' };
    const folded = clone(FIXTURE);
    folded.decisions = [mine];
    const p = await boot({ host: 'B', project: folded, outbox: [mine, fresh] });
    const got = clip(p);
    assert.match(p.text('[data-akuko-export]'), /\(1\)/);
    click(p, '[data-akuko-export]');
    await p.tick();
    assert.deepEqual((got[0] ?? '').trim().split('\n').map((l) => JSON.parse(l).id), [fresh.id]);
    assert.match(toast(p).textContent ?? '', /Copied 1 decision \(1 already in your project\)/);
    assert.equal(p.w.akukoDecisions.all().length, 2, 'the outbox itself is untouched');
    p.close();
  });

  it('when the clipboard fails it lists the decisions in a read-only box, and the toast is not read out twice', async () => {
    const p = await boot({ host: 'B' });
    p.w.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    click(p, '[data-akuko-export]');
    await p.tick();
    const ta = p.d.querySelector('#copy-fallback');
    assert.equal(ta.hidden, false);
    assert.ok(ta.readOnly && !ta.hasAttribute('data-akuko-action'));
    assert.equal(JSON.parse(ta.value.trim()).unit, 'sc2_sh4');
    assert.equal(p.d.querySelector('#toast').getAttribute('aria-hidden'), 'true');
    p.close();
  });

  it('with nothing new it says so and copies nothing', async () => {
    const folded = clone(FIXTURE);
    folded.decisions = [mine];
    const p = await boot({ host: 'B', project: folded, outbox: [mine] });
    const got = clip(p);
    click(p, '[data-akuko-export]');
    await p.tick();
    assert.deepEqual(got, []);
    assert.match(toast(p).textContent ?? '', /Nothing new to copy: 1 decision already in your project/);
    p.close();
  });

  it('window.akukoDecisions.jsonl() hands a reader (the desktop app) every decision made on the page', async () => {
    const p = await boot({ host: 'B' });
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    const lines = String(p.w.akukoDecisions.jsonl()).trim().split('\n').map((l: string) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].action, 'approve');
    assert.equal(lines[0].view, 'default-board@0.12');
    p.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// WP-29: a real-project-shaped film (211 shots, a cold open and ten parts, cards, rules, gates)
// ─────────────────────────────────────────────────────────────────────────

describe('default board: a 211-shot project (WP-29)', { timeout: 600_000 }, () => {
  const BIG: AkukoProject = bigProject();
  const asPage = (x: AkukoProject) => clone(x) as unknown as Project;
  const shotEls = (p: Page) => p.d.querySelectorAll('[data-akuko-field="shot"]').length;
  const timings: Record<string, number> = {};
  const timed = async (label: string, fn: () => void, p: Page) => { const t = performance.now(); fn(); await p.tick(10); timings[label] = Math.round(performance.now() - t); };

  it('renders every shot and card; the part filter shows one part (P7: 11 shots and its card) and back', async () => {
    const t0 = performance.now();
    const p = await boot({ host: 'B', project: asPage(BIG) });
    timings['open the board (jsdom, includes parsing the page)'] = Math.round(performance.now() - t0);
    assert.equal(shotEls(p), 211);
    assert.equal(p.d.querySelectorAll('[id^="card-card_"]').length, 12);
    assert.equal(p.d.querySelectorAll('#lining [data-akuko-field="script-tag"]').length, 211);
    const chips = Array.from(p.d.querySelectorAll('#parts [data-act="part"]')).map((b: any) => b.getAttribute('data-id'));
    assert.deepEqual(chips, ['all', ...PART_SIZES.map(([id]) => id)]);
    assert.match(p.text('#cut'), /^Film \d+:\d\d\.\d\d · 11 parts$/);
    await timed('show one part (P7)', () => click(p, '#parts [data-act="part"][data-id="P7"]'), p);
    assert.equal(shotEls(p), 11);
    assert.deepEqual(Array.from(p.d.querySelectorAll('[data-akuko-field="shot"]')).map((e: any) => e.getAttribute('data-akuko-unit')), BIG.shots.filter((s) => s.part === 'P7').map((s) => s.id));
    assert.deepEqual(Array.from(p.d.querySelectorAll('[id^="card-card_"]')).map((e: any) => e.id), ['card-card_P7-CARD']);
    assert.equal(p.d.querySelectorAll('#lining .tag').length, 11, 'the script shows the part too');
    const p7 = BIG.shots.filter((s) => s.part === 'P7');
    const ftc = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
    assert.equal(p.text('#cut'), `P7 · 11 shots · ${ftc(p7[0]!.film!.in_s)}–${ftc(p7.at(-1)!.film!.out_s)} · 8/11 approved`);
    assert.match(p.text('#filters'), /^All 11 ?Pending review 2 ?Needs rework 1 ?Approved 8$/);
    assert.equal(p.num('waiting-shots'), BIG.shots.filter((s) => s.status === 'pending-review').length, '"your move" still counts the whole film');
    await timed('back to every part', () => click(p, '#parts [data-act="part"][data-id="all"]'), p);
    assert.equal(shotEls(p), 211);
    p.close();
  });

  it('a link with #part=P7 opens the one-part view; approving a shot there re-renders only what changed', async () => {
    const p = await boot({ host: 'B', project: asPage(BIG), url: 'https://board.test/views/default-board.html#part=P7' });
    assert.equal(shotEls(p), 11);
    const id = 'S19-030';
    click(p, `[data-act="sel"][data-id="${id}"]`);
    await p.tick();
    const sideways = p.d.querySelector('#p-ledger > .rp-body');
    await timed('approve one shot (one part shown)', () => click(p, `[data-akuko-action="approve"][data-akuko-unit="${id}"]`), p);
    assert.equal(statusOf(p, id), 'approved');
    assert.equal(p.d.querySelector('#p-ledger > .rp-body'), sideways, 'a panel that did not change is not rebuilt');
    const [d] = p.w.akukoDecisions.all() as Decision[];
    assert.deepEqual([d?.action, d?.unit, d?.stage, d?.view], ['approve', id, 'sketch', 'default-board@0.12']);
    p.close();
  });

  it('cards are review items: one approve each, then undo, never a second approve', async () => {
    const p = await boot({ host: 'B', project: asPage(BIG) });
    const before = p.num('waiting-other');
    const sel = '[data-akuko-action="approve"][data-akuko-unit="card_P7-CARD"]';
    assert.equal(p.d.querySelectorAll(sel).length, 1);
    await timed('approve a card (every part shown)', () => click(p, sel), p);
    assert.equal(p.d.querySelectorAll(sel).length, 0, 'approved once');
    assert.ok(p.d.querySelector('[data-akuko-action="undo"][data-akuko-unit="card_P7-CARD"]'));
    assert.equal(p.num('waiting-other'), before - 1);
    const all = p.w.akukoDecisions.all() as Decision[];
    assert.deepEqual(JSON.parse(JSON.stringify(all.map((x) => [x.action, x.unit, x.stage]))), [['approve', 'card_P7-CARD', 'export']]);
    assert.match(p.text('#card-card_P7-CARD'), /P7 card · \.\.\/Cards\/P7-CARD\.png/);
    assert.ok(!p.d.querySelector('#p-bible [data-akuko-unit="card_P7-CARD"]'), 'cards are not listed again under Bible');
    p.close();
  });

  it('shows the rules (read-only) and the gates with their scope progress, matching decisions/gates.ts', async () => {
    const signed = signGate(clone(BIG), { gate: 'G-LOOK', by: 'p-sign', via: 'email', note: 'Replied yes.', at: '2026-11-10T08:15:00Z' }).project;
    const p = await boot({ host: 'B', project: asPage(signed) });
    const tabs = Array.from(p.d.querySelectorAll('#rail-tabs [role="tab"]')).map((t: any) => t.getAttribute('data-id'));
    assert.deepEqual(tabs, ['bible', 'ledger', 'gates', 'rules']);
    const rules = p.text('#p-rules');
    for (const want of ['brandname', 'allowed: flagstone', '“text, signs, logos, captions” in the negative prompt', 'only for Ada, now (invented)', 'and slices of it', 'Ben (invented)', 'Required']) assert.ok(rules.includes(want), `rules panel lacks ${want}`);
    assert.equal(p.d.querySelectorAll('#p-rules button, #p-rules [data-akuko-action], #p-gates [data-akuko-action]').length, 0, 'read-only: no control writes anything there');
    for (const g of gateStatuses(signed)) {
      assert.match(p.text(`[data-gate-progress="${g.id}"]`), new RegExp(`^${g.approved}/${g.total} approved`), g.id);
    }
    assert.match(p.text('[data-gate-signed="G-LOOK"]'), /^Signed by Sign-off Person \(invented\) \(sign-off\) · via email · Nov 10 · 08:15 UTC ?Replied yes\. ?Recorded on their word: attested, not proven\.$/);
    assert.equal(p.d.querySelector('[data-gate-signed="G-PILOT"]'), null);
    assert.match(p.text('#gate-G-PILOT'), /Not signed\. Only Sign-off Person \(invented\) can sign it/);
    assert.match(p.text('#p-gates'), /Approves day to day: Day Approver \(invented\).*Signs gates: Sign-off Person \(invented\)/);
    assert.equal(p.d.querySelectorAll('[data-akuko-unit="G-LOOK"], [data-akuko-unit="G-PILOT"]').length, 0, 'no decision control is aimed at a gate');
    click(p, '#gate-G-PILOT [data-act="part"]');
    await p.tick();
    assert.equal(shotEls(p), 11, '"Show P7 shots" opens the part');
    p.close();
  });

  it('the shot detail carries what the sheet gave it: part, tier, framing, lighting, lines, film time', async () => {
    const p = await boot({ host: 'B', project: asPage(BIG), url: 'https://board.test/views/default-board.html#part=P7' });
    click(p, '[data-act="sel"][data-id="S19-070"]');
    await p.tick();
    const det = p.text('[data-akuko-view="shot-detail"]').replace(/\s+/g, '');
    for (const want of ['Part P7', 'Lighting L-DUSK · low amber dusk light', 'Sheet row S19-070', 'Q01 · spoken · ADA-NOW: An invented line.', 'Negative: text, signs, logos, captions']) assert.ok(det.includes(want.replace(/\s+/g, '')),`detail lacks ${want}: ${det.slice(0, 400)}`);
    p.close();
  });

  it('units removed from the sheet sit in a collapsed group with no approve, and "your move" leaves them out', async () => {
    const q = clone(BIG);
    const at = '2026-11-10T07:00:00Z';
    const gone = q.shots.find((s) => s.id === 'S19-030')!;
    assert.equal(gone.status, 'pending-review');
    gone.source = { kind: 'sheet', id: gone.id, removed_at: at };
    q.assets.find((a) => a.id === 'card_P7-CARD')!.source = { kind: 'sheet', id: 'P7-CARD', removed_at: at };
    const p = await boot({ host: 'B', project: asPage(q), url: 'https://board.test/views/default-board.html#part=P7' });
    assert.equal(p.num('waiting-shots'), BIG.shots.filter((s) => s.status === 'pending-review').length - 1);
    assert.equal(p.num('waiting-other'), BIG.assets.filter((a) => a.status === 'pending-review').length - 1);
    const grp = p.d.querySelector('#removed-grp');
    assert.ok(grp, 'the group is there');
    assert.equal(grp.open, false, 'collapsed');
    assert.deepEqual(Array.from(grp.querySelectorAll('li')).map((li: any) => li.id), ['gone-S19-030', 'gone-card_P7-CARD']);
    assert.match(p.text('#removed-grp summary'), /^2 ?Removed from the sheet/);
    assert.equal(grp.querySelectorAll('button, [data-akuko-action]').length, 0, 'nothing in it decides anything');
    assert.equal(p.d.querySelectorAll('[data-akuko-action][data-akuko-unit="S19-030"], [data-akuko-action][data-akuko-unit="card_P7-CARD"]').length, 0);
    assert.equal(p.d.querySelectorAll('#shotlist [data-akuko-field="shot"]').length - grp.querySelectorAll('[data-akuko-field="shot"]').length, 10, 'the part lists its 10 live shots');
    assert.equal(p.d.querySelectorAll('#lining .tag').length, 10);
    assert.equal(p.d.querySelector('[data-act="sel"][data-id="S19-030"]'), null, 'a removed shot is never opened for review');
    p.close();
  });

  // Review F1 (reviewer's probe "next across parts"): the next-shot actions never dead-end in a one-part view.
  it('"Review next shot" in a part with nothing waiting opens the next waiting shot and its part', async () => {
    const q = clone(BIG);
    for (const s of q.shots) if (s.part === 'P7' && s.status !== 'approved') s.status = 'approved';
    const waiting = q.shots.filter((s) => s.status === 'pending-review');
    assert.ok(waiting.length > 0 && waiting.every((s) => s.part !== 'P7'));
    const p = await boot({ host: 'B', project: asPage(q), url: 'https://board.test/views/default-board.html#part=P7' });
    click(p, '#next [data-act="next"]');
    await p.tick();
    const sel = p.d.querySelector('.shot.is-sel');
    assert.ok(sel, 'a shot is selected');
    const id = sel.getAttribute('data-akuko-unit');
    assert.ok(waiting.some((s) => s.id === id), `${id} is waiting for review`);
    assert.equal(p.d.querySelector('#parts [aria-pressed="true"]').getAttribute('data-id'), q.shots.find((s) => s.id === id)!.part, 'its part is shown');
    assert.ok(p.d.querySelector(`[data-akuko-view="shot-detail"][data-akuko-unit="${id}"]`), 'and its detail is open');
    p.close();
  });

  it('in a part with a shot waiting, "next" stays in that part', async () => {
    const p = await boot({ host: 'B', project: asPage(BIG), url: 'https://board.test/views/default-board.html#part=P7' });
    click(p, '#next [data-act="next"]');
    await p.tick();
    const id = p.d.querySelector('.shot.is-sel')?.getAttribute('data-akuko-unit');
    assert.equal(BIG.shots.find((s) => s.id === id)?.part, 'P7');
    assert.equal(p.d.querySelector('#parts [aria-pressed="true"]').getAttribute('data-id'), 'P7');
    p.close();
  });

  it('a spend job naming a shot of another part opens that part when you pick the shot (reviewer probe)', async () => {
    const q = clone(BIG);
    const s1 = q.shots.find((s) => s.part === 'P1')!;
    q.pending_spend = [{ id: 'job_x', stage: 'keyframes', label: 'Key frames P1', units: [s1.id], provider: 'Gemini image', model: 'm', estimate: 0.5, status: 'awaiting-approval' }];
    const p = await boot({ host: 'B', project: asPage(q), url: 'https://board.test/views/default-board.html#part=P7' });
    assert.equal(p.d.querySelectorAll('#p-spend [data-akuko-field="job"]').length, 1, 'the spend gate shows every job, whatever part is shown');
    assert.equal(p.num('waiting-spend'), 1);
    click(p, `#p-spend [data-act="sel-unit"][data-id="${s1.id}"]`);
    await p.tick();
    assert.equal(p.d.querySelector('#parts [aria-pressed="true"]').getAttribute('data-id'), 'P1');
    assert.equal(p.d.querySelector('.shot.is-sel')?.getAttribute('data-akuko-unit'), s1.id);
    p.close();
  });

  // Review F2: a removed shot's key frame is out of review too.
  it("a removed shot's waiting key frame is not in \"your move\" and has no approve", async () => {
    const q = clone(BIG);
    const before = BIG.assets.filter((a) => a.status === 'pending-review').length;
    const kf = q.assets.find((a) => a.id === 'S19-050_keyframe')!;
    assert.equal(kf.status, 'pending-review');
    q.shots.find((s) => s.id === 'S19-050')!.source = { kind: 'sheet', id: 'S19-050', removed_at: '2026-11-10T07:00:00Z' };
    const p = await boot({ host: 'B', project: asPage(q) });
    assert.equal(p.num('waiting-other'), before - 1);
    assert.equal(p.d.querySelectorAll('[data-akuko-action][data-akuko-unit="S19-050_keyframe"]').length, 0);
    assert.match(p.text('#bib-S19-050_keyframe'), /Removed from the sheet/);
    p.close();
  });

  // WP-32 (old WP-31): an idle clip (its shot is no longer a video shot) is shown as idle, never counted in "your move";
  // an approved paid job for it shows as idle, not as queued work. The money still counts it, exactly as the spend gate does.
  it('an idle clip is shown as idle and left out of "your move"; its approved job shows as idle', async () => {
    const q = clone(BIG);
    const before = BIG.assets.filter((a) => a.status === 'pending-review').length;
    const clip = (shot: string) => ({ id: `${shot}_clip`, kind: 'clip', stage: 'motion', status: 'pending-review', owner: shot, tags: ['clip'], comments: [], file: { uri: `motion/${shot}.mp4`, mime: 'video/mp4' } }) as never;
    q.shots.find((s) => s.id === 'S19-070')!.treatment = 'still-move'; // planned as video once, then made a still-move shot
    q.shots.find((s) => s.id === 'S19-060')!.treatment = 'video';
    q.assets.push(clip('S19-070'), clip('S19-060'));
    q.pending_spend = [{ id: 'job_mo_idle', stage: 'motion', label: 'Clip S19-070', units: ['S19-070_clip'], provider: 'fal-video', model: 'm', estimate: 0.5, status: 'approved' }];
    const p = await boot({ host: 'B', project: asPage(q) });
    assert.equal(p.num('waiting-other'), before + 1, 'the video shot\'s clip counts; the idle one does not');
    assert.match(p.text('#bib-S19-070_clip'), /Idle\s*Kept, not counted: the shot is still-move, not a video shot/);
    assert.ok(!/Idle/.test(p.text('#bib-S19-060_clip')));
    const job = p.text('#p-spend [data-akuko-field="job"]');
    assert.match(job, /Approved · idle/);
    assert.match(job, /no longer asks for it/);
    assert.match(p.text('[data-akuko-stage="motion"]'), /Spend approved · idle/);
    assert.equal(p.d.querySelector('#p-spend [data-akuko-field="job"] [data-akuko-field="status"]').getAttribute('data-akuko-status'), 'approved', 'the job\'s own status is unchanged');
    p.close();
  });

  it('text from the project never becomes markup on the board (reviewer probe)', async () => {
    const q = clone(BIG) as any;
    const X = '"><img src=x onerror="window.__pwn=1"><script>window.__pwn=2</script>akuko-decision __ikenga';
    q.project.title = X; q.gates[0].title = X; q.people[1].name = X; q.rules.banned[0].term = X; q.rules.banned[0].note = X;
    q.assets.find((a: any) => a.kind === 'card').name = X;
    Object.assign(q.shots[0], { action: X, prompt: X, notes: X, negative: X, motion_note: X, framing: X });
    q.scenes[0].summary = X;
    q.gates[0].signed = { by: q.people[1].id, role: 'signoff', at: '2026-11-10T08:00:00Z', via: X, note: X };
    const p = await boot({ host: 'B', project: q });
    click(p, `[data-act="sel"][data-id="${q.shots[0].id}"]`);
    await p.tick();
    assert.equal(p.d.querySelectorAll('img').length, 0);
    assert.equal(p.w.__pwn, undefined);
    assert.ok(p.text('#gate-G-LOOK').includes('"><img src=x'), 'shown as text');
    p.close();
  });

  it('decisions written by the @0.1 and @0.2 boards still fold on a real-project-shaped film', () => {
    const p = clone(BIG);
    const units = [['S19-030', 'sketch'], ['card_P7-CARD', 'export'], ['S19-050_keyframe', 'keyframes']] as const;
    for (const view of ['default-board@0.1', 'default-board@0.2', 'default-board@0.3', 'default-board@0.4', 'default-board@0.5', 'default-board@0.6', 'default-board@0.7', 'default-board@0.8', 'default-board@0.9', 'default-board@0.10', 'default-board@0.11', 'default-board@0.12']) {
      const ds = units.map(([unit, stage], i) => ({ id: uuid(100 + i), action: 'approve', unit, stage, by: 'you', at: `2026-11-10T10:0${i}:00Z`, view }) as Decision);
      const { report, project } = foldDecisions(structuredClone(p), ds, { conformed: CONFORMED });
      assert.deepEqual(report.rejected, [], view);
      assert.equal(report.applied.length, 3, view);
      assert.deepEqual(project.gates, p.gates, 'and no gate is signed by it');
    }
  });

  after(() => {
    // Measured, not asserted tightly: jsdom parses HTML far slower than a browser (views/README.md has the numbers).
    console.log(`# board render timing with 211 shots (jsdom): ${JSON.stringify(timings)}`);
    for (const [k, ms] of Object.entries(timings)) if (!/open the board/.test(k)) assert.ok(ms < 30_000, `${k} took ${ms} ms`);
  });
});

// @0.5: what came out of the live claude.ai run of 2026-11-11 (pictures, stage lens, intake, next, per-stage status, done line)
// ─────────────────────────────────────────────────────────────────────────

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const withFiles = (mutate?: (p: any) => void): Project => {
  const p = clone(FIXTURE) as any;
  const file = (id: string, uri: string, mime = 'image/png') => { const a = p.assets.find((x: any) => x.id === id); a.file = { uri, mime }; };
  file('char_narrator_portrait', '/_blob/df0bf2286219479622863085fab2df4e');
  file('char_oldman_turnaround', '/_blob/0a1b2c3d4e5f60718293a4b5c6d7e8f9');
  file('loc_bedroom_plate', 'https://images.example.com/plate.png');
  file('loc_hallway_plate', 'bible/locations/loc_hallway/refs/plate.png');
  mutate?.(p);
  return p as Project;
};

describe('default board @0.5: pictures', () => {
  it('claude.ai: shows a bible picture stored as /_blob/<id>, with alt text, and never loads a remote URL', async () => {
    const proj = withFiles();
    const p = await boot({ host: 'A', db: newDb(proj), project: proj });
    const img = p.d.querySelector('#bib-char_narrator [data-ak-img="/_blob/df0bf2286219479622863085fab2df4e"]');
    assert.ok(img, 'the portrait is an <img>');
    assert.equal(img.getAttribute('src'), '/_blob/df0bf2286219479622863085fab2df4e');
    assert.match(img.getAttribute('alt'), /Portrait of The Narrator/);
    assert.doesNotMatch(p.text('#p-bible'), /no image in this board/);
    assert.equal(p.d.querySelectorAll('img[src^="http"], img[src^="//"]').length, 0, 'no remote picture');
    assert.match(p.text('#bib-loc_bedroom'), /image not available here/);
    // a project-relative path with no publisher link or served project can't load from here: a labelled frame instead
    assert.match(p.text('#bib-loc_hallway'), /image not available here/);
    p.close();
  });

  it('a picture opens larger in a dialog that Escape and Close shut, and focus goes back to the picture', async () => {
    const proj = withFiles();
    const p = await boot({ host: 'A', db: newDb(proj), project: proj });
    p.d.querySelector('#bib-char_narrator button.zoom').focus();
    click(p, '#bib-char_narrator button.zoom');
    const lb = p.d.getElementById('lightbox');
    assert.equal(lb.hidden, false);
    assert.equal(lb.getAttribute('role'), 'dialog');
    assert.equal(p.d.querySelector('#lb-media img').getAttribute('src'), '/_blob/df0bf2286219479622863085fab2df4e');
    assert.equal(p.d.activeElement.id, 'lb-close');
    p.d.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(p.d.activeElement.id, 'lb-close', 'focus stays in the dialog');
    p.d.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(lb.hidden, true);
    assert.equal(p.d.activeElement.getAttribute('data-act'), 'zoom', 'focus is back on the picture');
    click(p, '#bib-char_narrator button.zoom');
    click(p, '#lb-close');
    assert.equal(lb.hidden, true);
    assert.deepEqual(Array.from(p.w.akukoDecisions.all()), [], 'looking writes nothing');
    p.close();
  });

  it('a local file shows the thumbnail the publisher embedded, and refuses anything that is not an image data URI or a safe relative link', async () => {
    const proj = withFiles((x) => {
      x._board = {
        thumbs: { 'bible/locations/loc_hallway/refs/plate.png': PNG, '/_blob/0a1b2c3d4e5f60718293a4b5c6d7e8f9': 'data:text/html;base64,PHNjcmlwdD4=' },
        links: { 'https://images.example.com/plate.png': 'javascript:alert(1)' },
      };
    });
    const p = await boot({ host: 'B', project: proj, url: 'file:///C:/film/views/default-board.html' });
    assert.equal(p.d.querySelector('#bib-loc_hallway img').getAttribute('src'), PNG);
    assert.equal(p.d.querySelectorAll('img[src^="data:text"], img[src^="javascript"]').length, 0);
    p.close();
  });

  it('a picture that fails to load becomes a labelled frame', async () => {
    const proj = withFiles();
    const p = await boot({ host: 'A', db: newDb(proj), project: proj });
    p.d.querySelector('#bib-char_narrator img').dispatchEvent(new p.w.Event('error'));
    await p.tick();
    assert.equal(p.d.querySelector('#bib-char_narrator img'), null);
    assert.match(p.text('#bib-char_narrator'), /image not available here/);
    p.close();
  });

  it('a shot shows its key frame once there is one: in the shot list and large in its detail', async () => {
    const proj = withFiles((x) => {
      x.assets.push({ id: 'sc2_sh4_keyframe', stage: 'keyframes', status: 'pending-review', comments: [], kind: 'keyframe', owner: 'sc2_sh4', tags: ['keyframe'], file: { uri: '/_blob/aaaabbbbccccddddeeeeffff00001111', mime: 'image/png' } });
    });
    const p = await boot({ host: 'A', db: newDb(proj), project: proj });
    assert.ok(p.d.querySelector('#shot-sc2_sh4 .shot-row .thumb img[src="/_blob/aaaabbbbccccddddeeeeffff00001111"]'), 'row thumbnail is the key frame');
    assert.ok(p.d.querySelector('#shot-sc2_sh1 .shot-row .thumb svg'), 'a shot without one keeps its sketch panel');
    assert.ok(p.d.querySelector('#det-sc2_sh4 button.zoom img[src="/_blob/aaaabbbbccccddddeeeeffff00001111"]'), 'and the detail shows it large');
    assert.ok(p.d.querySelector('#det-sc2_sh4 [data-akuko-action="approve"][data-akuko-unit="sc2_sh4_keyframe"]'), 'with its own Approve');
    click(p, '#det-sc2_sh4 button.zoom[data-id="z:panel:sc2_sh4"]');
    assert.ok(p.d.querySelector('#lb-media svg'), 'the sketch panel opens larger too');
    p.close();
  });
});

describe('default board @0.5: stages, intake, next, per-stage status, done', () => {
  const atIntake = () => {
    const p = clone(FIXTURE) as any;
    p.current_stage = 'intake';
    for (const k of Object.keys(p.stages)) p.stages[k] = { state: 'locked' };
    p.stages.intake = { state: 'in-review' };
    p.shots = []; p.scenes = []; p.pending_spend = []; p.ledger = []; p.budget.spent = 0;
    p.bible = { characters: [], locations: [], styles: [] };
    p.assets = [
      { id: 'script-source', stage: 'intake', status: 'pending-review', comments: [], kind: 'other', name: 'Source text', tags: ['source'], file: { uri: 'script/source.md', mime: 'text/markdown' } },
      { id: 'script-screenplay', stage: 'intake', status: 'pending-review', comments: [], kind: 'other', name: 'Screenplay', tags: ['screenplay'], file: { uri: 'script/screenplay.fountain', mime: 'text/plain' } },
    ];
    p._board = { texts: { 'script/screenplay.fountain': 'INT. HALLWAY - NIGHT. A lantern.' } };
    return p as Project;
  };

  it('intake documents are shown under Intake, not in the bible, and the header names the right place', async () => {
    const p = await boot({ host: 'B', project: atIntake() });
    assert.equal(p.num('waiting-other'), 2);
    assert.equal(p.text('#next [data-act="next"]'), 'Open intake');
    assert.match(p.text('#next .next-main'), /2 intake documents waiting/);
    assert.match(p.text('#intake-box'), /Source text/);
    assert.match(p.text('#intake-box'), /INT\. HALLWAY - NIGHT/, 'the screenplay can be read on the board');
    assert.ok(p.d.querySelector('#intake-box [data-akuko-action="approve"][data-akuko-unit="script-screenplay"]'));
    assert.doesNotMatch(p.text('#p-bible'), /Other items to review|script-source/);
    assert.match(p.text('[data-akuko-stage="intake"] .st-s'), /2 to review/);
    assert.doesNotMatch(p.text('[data-akuko-stage="bible"]'), /to review/);
    click(p, '#next [data-act="next"]');
    await p.tick();
    assert.equal(p.d.activeElement.getAttribute('data-k'), 'unit-ok:doc:script-source', 'focus lands on the first waiting document');
    click(p, '#intake-box [data-akuko-action="approve"][data-akuko-unit="script-source"]');
    await p.tick();
    assert.equal(p.num('waiting-other'), 1);
    assert.equal(p.w.akukoDecisions.all()[0].stage, 'intake');
    p.close();
  });

  it('every clickable stage opens a lens, marked pressed, and a second click closes it', async () => {
    const p = await boot({ host: 'B', project: withFiles() });
    click(p, '[data-akuko-stage="bible"] button.stage-in');
    await p.tick();
    assert.equal(p.d.querySelector('[data-akuko-stage="bible"] button.stage-in').getAttribute('aria-pressed'), 'true');
    assert.equal(p.d.querySelector('[data-akuko-stage="bible"]').getAttribute('data-lens'), '1');
    assert.match(p.text('#lens'), /Bibles/);
    assert.ok(p.d.querySelectorAll('#lens .gal figure').length >= 6, 'every bible picture, large');
    click(p, '[data-akuko-stage="breakdown"] button.stage-in');
    await p.tick();
    assert.equal(p.d.querySelector('[data-akuko-stage="bible"] button.stage-in').getAttribute('aria-pressed'), 'false');
    assert.match(p.text('#lens'), /Breakdown/);
    const flags = Array.from(p.d.querySelectorAll('#shotlist [data-lens-status]')) as any[];
    assert.equal(flags.length, 12, 'each shot says how it stands at Breakdown');
    assert.ok(flags.every((f) => f.getAttribute('data-lens-status') === 'approved'), 'every shot passed breakdown');
    click(p, '[data-akuko-stage="breakdown"] button.stage-in');
    await p.tick();
    assert.equal(p.text('#lens'), '');
    assert.equal(p.d.querySelectorAll('#shotlist [data-lens-status]').length, 0);
    click(p, '[data-akuko-stage="keyframes"] button.stage-in');
    await p.tick();
    assert.ok(p.d.querySelector('#lens [data-act="stage-gate"]'), 'a stage with a paid job waiting points at the spend gate');
    assert.deepEqual(Array.from(p.w.akukoDecisions.all()), []);
    p.close();
  });

  it('"Review next shot" starts at the first waiting shot in film order', async () => {
    const proj = clone(FIXTURE);
    for (const id of ['sc1_sh1', 'sc1_sh2']) proj.shots.find((s) => s.id === id)!.status = 'pending-review';
    const p = await boot({ host: 'B', project: proj });
    assert.equal(p.d.querySelector('.shot.is-sel').getAttribute('data-akuko-unit'), 'sc1_sh1', 'the board opens on the first waiting shot');
    click(p, '#next [data-act="next"]');
    await p.tick();
    assert.equal(p.d.querySelector('.shot.is-sel').getAttribute('data-akuko-unit'), 'sc1_sh1', 'and next does not skip it');
    click(p, '#shot-sc4_sh2 .shot-row');
    await p.tick();
    click(p, '#next [data-act="next"]');
    await p.tick();
    assert.equal(p.d.querySelector('.shot.is-sel').getAttribute('data-akuko-unit'), 'sc1_sh1', 'from anywhere, back to the first waiting');
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc1_sh1"]');
    await p.tick();
    click(p, '#next [data-act="next"]');
    await p.tick();
    assert.equal(p.d.querySelector('.shot.is-sel').getAttribute('data-akuko-unit'), 'sc1_sh2');
    p.close();
  });

  it('a breakdown approval never shows as the sketch one: status and undo use the current stage only', async () => {
    const proj = clone(FIXTURE) as any;
    const shot = proj.shots.find((s: any) => s.id === 'sc2_sh4');
    const did = uuid(71);
    proj.decisions = [{ id: did, action: 'approve', unit: 'sc2_sh4', stage: 'breakdown', by: 'you', at: '2026-11-11T09:00:00Z', view: 'default-board@0.4' }];
    shot.comments = [
      { ts: '2026-11-11T09:00:00Z', stage: 'breakdown', author: 'agent', text: 'Status: pending-review → approved', decision: did },
      { ts: '2026-11-11T09:00:00Z', stage: 'breakdown', author: 'you', text: '', decision: did },
    ];
    // and one breakdown-stage approval still in the page's outbox, never folded
    const out = [{ id: uuid(72), action: 'approve', unit: 'sc4_sh2', stage: 'breakdown', by: 'you', at: '2026-11-11T09:01:00Z', view: 'default-board@0.4' }];
    const p = await boot({ host: 'B', project: proj as Project, outbox: out });
    assert.equal(statusOf(p, 'sc2_sh4'), 'pending-review');
    assert.equal(statusOf(p, 'sc4_sh2'), 'pending-review', 'an unfolded decision from another stage changes nothing');
    assert.equal(p.num('waiting-shots'), 2);
    const det = p.text('#det-sc2_sh4');
    assert.doesNotMatch(det, /approved this panel\./);
    assert.equal(p.d.querySelector('#det-sc2_sh4 [data-akuko-action="undo"]'), null, 'no Undo for a decision of another stage');
    assert.notEqual(p.d.querySelector('#det-sc2_sh4 [data-akuko-action="approve"]').getAttribute('aria-disabled'), 'true', 'Approve is live');
    assert.match(det, /approved this shot.*Breakdown/, 'the thread says it was the breakdown approval');
    click(p, '[data-akuko-action="approve"][data-akuko-unit="sc2_sh4"]');
    await p.tick();
    assert.equal(statusOf(p, 'sc2_sh4'), 'approved');
    assert.match(p.text('#det-sc2_sh4'), /Approved\. akuko picks this up/);
    p.close();
  });

  // @0.6 (live claude.ai run, 2026-11-12): a note written while the film was at motion read "Sketch board".
  it('labels a note "Note on the shot", not with the stage the shot sits at; a request keeps its stage', async () => {
    const proj = clone(FIXTURE) as any;
    const shot = proj.shots.find((s: any) => s.id === 'sc4_sh2');
    const nid = uuid(81);
    const rid = uuid(82);
    proj.decisions = [
      { id: nid, action: 'note', unit: 'sc4_sh2', stage: 'sketch', by: 'you', at: '2026-11-12T09:00:00Z', view: 'default-board@0.5', text: '4b check' },
      { id: rid, action: 'request-changes', unit: 'sc4_sh2', stage: 'sketch', by: 'you', at: '2026-11-12T09:01:00Z', view: 'default-board@0.5', text: 'Tighter, please.' },
    ];
    shot.comments = [
      { ts: '2026-11-12T09:00:00Z', stage: 'sketch', author: 'you', text: '4b check', decision: nid },
      { ts: '2026-11-12T09:01:00Z', stage: 'sketch', author: 'agent', text: 'Status: pending-review → needs-rework', decision: rid },
      { ts: '2026-11-12T09:01:00Z', stage: 'sketch', author: 'you', text: 'Tighter, please.', decision: rid },
    ];
    shot.status = 'needs-rework';
    const p = await boot({ host: 'B', project: proj as Project });
    if (!p.d.querySelector('#det-sc4_sh2')) { click(p, '#shot-sc4_sh2 .shot-row'); await p.tick(); }
    const items = [...p.d.querySelectorAll('#det-sc4_sh2 .thread li')].map((li: any) => li.textContent as string);
    const note = items.find((t) => t.includes('4b check'))!;
    assert.match(note, /Note on the shot/);
    assert.doesNotMatch(note, /Sketch board/, 'a note does not claim when it was written');
    assert.match(items.find((t) => t.includes('Tighter, please.'))!, /requested changes.*Sketch board/);
    p.close();
  });

  it('once the current stage has nothing waiting, "your move" offers words to paste into chat, copied on click', async () => {
    const proj = clone(FIXTURE);
    for (const s of proj.shots) if (s.status === 'pending-review') s.status = 'approved';
    const got: string[] = [];
    const p = await boot({ host: 'B', project: proj });
    p.w.navigator.clipboard.writeText = async (t: string) => { got.push(t); };
    assert.ok(p.d.querySelector('[data-done-line]'), 'the done line is there');
    assert.match(p.text('#done-text'), /finished reviewing Sketch board/);
    click(p, '[data-act="done-copy"]');
    await p.tick();
    assert.match(got[0] ?? '', /finished reviewing Sketch board/);
    assert.equal(p.text('[data-act="done-copy"]'), 'Copied');
    assert.match(p.text('#toast'), /Paste it into your chat/);
    assert.deepEqual(Array.from(p.w.akukoDecisions.all()), [], 'copying writes no decision');
    p.close();
    const q = await boot({ host: 'B' });
    assert.equal(q.d.querySelector('[data-done-line]'), null, 'not while shots of the current stage wait');
    q.close();
    const s = await boot({ host: 'B', sample: true });
    assert.equal(s.d.querySelector('[data-done-line]'), null, 'never on the sample');
    s.close();
  });
});

describe('default board @0.5: undoing an approval akuko already folded', () => {
  const folded = (trail: boolean) => {
    const p = clone(FIXTURE) as any;
    const did = 'e07bb128-0000-4000-8000-000000000001';
    p.assets.push({ id: 'sc4_sh2_keyframe', stage: 'keyframes', status: 'approved', kind: 'keyframe', owner: 'sc4_sh2', tags: ['keyframe'], file: { uri: '/_blob/aaaabbbbccccddddeeeeffff00002222', mime: 'image/png' },
      comments: trail ? [{ ts: '2026-11-11T10:00:00Z', stage: 'keyframes', author: 'agent', text: 'Status: pending-review → approved', decision: did }, { ts: '2026-11-11T10:00:00Z', stage: 'keyframes', author: 'you', text: '', decision: did }] : [] });
    p.decisions = [{ id: did, action: 'approve', unit: 'sc4_sh2_keyframe', stage: 'keyframes', by: 'you', at: '2026-11-11T10:00:00Z', view: 'default-board@0.4' }];
    return p as Project;
  };
  const kfAct = (p: Page, act: string) => p.d.querySelector(`#bib-sc4_sh2_keyframe [data-akuko-action="${act}"][data-akuko-unit="sc4_sh2_keyframe"]`);

  for (const trail of [true, false]) {
    it(`shows the unit waiting again with its Approve button, and the cycle repeats (${trail ? 'with' : 'without'} a status trail)`, async () => {
      const p = await boot({ host: 'B', project: folded(trail) });
      assert.equal(kfAct(p, 'approve'), null, 'approved: no Approve');
      assert.ok(kfAct(p, 'undo'), 'and an Undo for the folded approval');
      for (let round = 0; round < 2; round++) {
        click(p, `#bib-sc4_sh2_keyframe [data-akuko-action="undo"]`);
        await p.tick();
        assert.ok(kfAct(p, 'approve'), `round ${round}: after Undo the key frame can be approved again`);
        assert.match(p.text('#bib-sc4_sh2_keyframe'), /Pending review/);
        if (!p.d.querySelector('#det-sc4_sh2')) { click(p, '#shot-sc4_sh2 .shot-row'); await p.tick(); }
        assert.match(p.text('#det-sc4_sh2 .kf'), /Waiting for you/, 'the shot detail agrees');
        assert.ok(p.d.querySelector('#det-sc4_sh2 [data-akuko-action="approve"][data-akuko-unit="sc4_sh2_keyframe"]'));
        click(p, `#bib-sc4_sh2_keyframe [data-akuko-action="approve"]`);
        await p.tick();
        assert.equal(kfAct(p, 'approve'), null, `round ${round}: approved again`);
        assert.match(p.text('#bib-sc4_sh2_keyframe'), /Approved/);
      }
      const all = p.w.akukoDecisions.all() as { action: string; undoes?: string; stage: string }[];
      assert.deepEqual(Array.from(all.map((d) => d.action)), ['undo', 'approve', 'undo', 'approve']);
      assert.equal(all[0]!.undoes, 'e07bb128-0000-4000-8000-000000000001');
      assert.ok(all.every((d) => d.stage === 'keyframes'));
      p.close();
    });
  }
});

// ────────────────────────────────────────────────────────────────────────
// @0.7: confirmed batch approval (views/contract.md §4 "Batch approval")
// ────────────────────────────────────────────────────────────────────────

describe('default board: confirmed batch approval (@0.7)', { timeout: 600_000 }, () => {
  const BATCH = / · batch ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
  const visible = (p: Page, sel: string) => { const el = p.d.querySelector(sel); return !!el && !el.closest('[hidden]'); };
  const listed = (p: Page) => Array.from(p.d.querySelectorAll('#bp-box [data-akuko-batch-unit]')).map((e: any) => e.getAttribute('data-akuko-batch-unit'));

  it('one part: the opener only opens a confirm step; Cancel writes nothing; Confirm writes one approve per listed shot, one batch id; one click undoes it', async () => {
    const BIG = bigProject();
    const p7 = BIG.shots.filter((s) => s.part === 'P7');
    const waiting = p7.filter((s) => s.status === 'pending-review').map((s) => s.id);
    const back = p7.filter((s) => s.status === 'needs-rework').map((s) => s.id);
    assert.ok(waiting.length >= 2 && back.length >= 1, 'the fixture has shots waiting and one sent back in P7');
    const p = await boot({ host: 'B', project: clone(BIG) as unknown as Project, url: 'https://board.test/views/default-board.html#part=P7' });
    const opener = '#part-batch [data-akuko-batch="part:P7"]';
    assert.equal(p.text(opener), `Approve all ${waiting.length} shots in P7`);
    assert.match(p.text('#part-batch'), /1 sent back is left out/);
    assert.equal(p.d.querySelector(opener).hasAttribute('data-akuko-action'), false, 'the opener is not a decision control');
    assert.ok(!visible(p, '#batch'), 'no confirm step at load');
    const before = p.num('waiting-shots');

    click(p, opener);
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0, 'opening writes nothing');
    assert.ok(visible(p, '#batch'));
    assert.equal(p.d.querySelector('#bp-box').getAttribute('data-akuko-batch-panel'), 'part:P7');
    assert.deepEqual(listed(p), waiting, 'lists every shot waiting in P7, in film order');
    for (const id of back) assert.ok(!listed(p).includes(id), `${id} (sent back) is left out`);
    assert.equal(Number(p.d.querySelector('[data-akuko-batch-count]').getAttribute('data-akuko-batch-count')), waiting.length);
    assert.match(p.text('[data-akuko-batch-count]'), new RegExp(`^${waiting.length} shots in P7`));
    assert.equal(p.d.querySelectorAll('#bp-box input').length, 0, 'nothing to tick, so nothing pre-ticked');
    assert.equal(p.d.activeElement?.id, 'bp-h', 'focus goes to the question, not to Confirm');

    click(p, '[data-act="batch-cancel"]');
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0, 'Cancel writes nothing');
    assert.ok(!visible(p, '#batch'));

    // Escape closes it too
    click(p, opener);
    await p.tick();
    p.d.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await p.tick();
    assert.ok(!visible(p, '#batch'));
    assert.equal(p.w.akukoDecisions.all().length, 0);

    // waiting with it open writes nothing
    click(p, opener);
    await p.tick();
    await p.tick(300);
    assert.equal(p.w.akukoDecisions.all().length, 0);

    click(p, '[data-akuko-batch-confirm="part:P7"]');
    await p.tick();
    const ds = p.w.akukoDecisions.all() as Decision[];
    assert.deepEqual(JSON.parse(JSON.stringify(ds.map((d) => [d.action, d.unit, d.stage, d.by, d.view]))), waiting.map((id) => ['approve', id, 'sketch', 'you', 'default-board@0.12']));
    const ids = new Set(ds.map((d) => BATCH.exec(d.text ?? '')?.[1]));
    assert.equal(ids.size, 1);
    const bid = [...ids][0]!;
    assert.ok(bid);
    assert.equal(ds[0]!.text, `Approve all ${waiting.length} shots in P7 · batch ${bid}`);
    assert.ok(ds.every((d) => d.text === ds[0]!.text));
    for (const id of waiting) assert.equal(statusOf(p, id), 'approved');
    for (const id of back) assert.equal(statusOf(p, id), 'needs-rework');
    assert.equal(p.num('waiting-shots'), before - waiting.length);
    assert.ok(!visible(p, '#batch'));
    assert.equal(p.d.querySelector('#part-batch').textContent, '', 'nothing left to batch in P7');

    // the batch folds: every listed shot approved, the one sent back untouched
    const plain = JSON.parse(JSON.stringify(ds)) as Decision[];
    const folded = foldDecisions(structuredClone(BIG), plain, { conformed: CONFORMED });
    assert.deepEqual(folded.report.rejected, []);
    for (const id of waiting) assert.equal(folded.project.shots.find((s) => s.id === id)!.status, 'approved');

    // one click undoes the whole batch
    assert.ok(visible(p, '#batch-bar'));
    assert.equal(p.text(`[data-akuko-batch-undo="${bid}"]`), `Undo batch (${waiting.length})`);
    click(p, `[data-akuko-batch-undo="${bid}"]`);
    await p.tick();
    const undos = JSON.parse(JSON.stringify((p.w.akukoDecisions.all() as Decision[]).slice(ds.length))) as Decision[];
    // One undo per approval. The order they are written in is not part of the contract (views/contract.md §4),
    // and approvals written in the same millisecond can come back in either order, so compare them sorted.
    const byUnit = (a: unknown[], b: unknown[]) => String(a[1]).localeCompare(String(b[1]));
    assert.deepEqual(
      undos.map((d) => [d.action, d.unit, (d as { undoes?: string }).undoes]).sort(byUnit),
      plain.map((d) => ['undo', d.unit, d.id]).sort(byUnit),
    );
    assert.ok(undos.every((d) => BATCH.exec(d.text ?? '')?.[1] === bid));
    for (const id of waiting) assert.equal(statusOf(p, id), 'pending-review');
    assert.equal(p.num('waiting-shots'), before);
    assert.ok(!visible(p, '#batch-bar'));
    const undone = foldDecisions(folded.project, undos, { conformed: CONFORMED });
    assert.deepEqual(undone.report.rejected, []);
    for (const id of waiting) assert.equal(undone.project.shots.find((s) => s.id === id)!.status, 'pending-review');
    p.close();
  });

  it('the bible: "Approve all bible entries (N)" lists what waits, leaves out an image with no file, and confirms in one click', async () => {
    const proj = clone(FIXTURE) as any;
    proj.bible.characters.find((c: any) => c.id === 'char_officers').status = 'pending-review';
    proj.assets.find((a: any) => a.id === 'loc_bedroom_plate').file = { uri: 'bible/loc_bedroom_plate.png', mime: 'image/png' };
    const p = await boot({ host: 'B', project: proj });
    const opener = '#p-bible [data-akuko-batch="bible"]';
    assert.equal(p.text(opener), 'Approve all bible entries (2)');
    assert.equal(p.d.querySelector('#part-batch').textContent, '', 'no part view, no part batch');
    const other = p.num('waiting-other');
    click(p, opener);
    await p.tick();
    assert.deepEqual(listed(p).sort(), ['char_officers', 'loc_bedroom_plate']);
    assert.match(p.text('#bp-box .bp-skip'), /1 with no file yet/);
    assert.equal(p.w.akukoDecisions.all().length, 0);
    click(p, '[data-akuko-batch-confirm="bible"]');
    await p.tick();
    const ds = JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as Decision[];
    assert.deepEqual(ds.map((d) => [d.action, d.unit, d.stage]).sort(), [['approve', 'char_officers', 'bible'], ['approve', 'loc_bedroom_plate', 'bible']]);
    assert.equal(new Set(ds.map((d) => d.text)).size, 1);
    assert.match(ds[0]!.text ?? '', /^Approve all bible entries \(2\) · batch [0-9a-f-]{36}$/);
    assert.equal(p.num('waiting-other'), other - 2);
    assert.ok(!p.d.querySelector('[data-akuko-batch="bible"]'), 'nothing left that a batch may approve');
    p.close();
  });

  it('a sample project keeps the batch controls off', async () => {
    const proj = clone(FIXTURE) as any;
    proj.bible.characters.find((c: any) => c.id === 'char_officers').status = 'pending-review';
    const p = await boot({ host: 'B', project: { ...proj, _sample: true } });
    const el = p.d.querySelector('[data-akuko-batch="bible"]');
    assert.ok(el);
    assert.equal(el.getAttribute('aria-disabled'), 'true');
    click(p, '[data-akuko-batch="bible"]');
    await p.tick();
    assert.ok(!visible(p, '#batch'));
    assert.equal(p.w.akukoDecisions.all().length, 0);
    p.close();
  });
});

// ────────────────────────────────────────────────────────────────────────
// @0.8: bible images get Request changes and Add a note, like shots
// ────────────────────────────────────────────────────────────────────────

describe('default board: sending a bible image back (@0.8)', { timeout: 600_000 }, () => {
  const proj = () => {
    const q = clone(FIXTURE) as any;
    q.bible.characters.find((c: any) => c.id === 'char_officers').status = 'pending-review';
    q.assets.find((a: any) => a.id === 'loc_bedroom_plate').file = { uri: 'bible/loc_bedroom_plate.png', mime: 'image/png' };
    return q as Project;
  };
  const fire = (p: Page, el: any) => el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, view: p.w }));

  it('every reviewable bible item has Approve, Request changes and Add a note; an approved one offers Reopen', async () => {
    const p = await boot({ host: 'B', project: proj() });
    for (const id of ['loc_bedroom_plate', 'char_oldman_turnaround', 'char_officers']) {
      for (const a of ['approve', 'request-changes', 'note']) assert.ok(p.d.querySelector(`#p-bible [data-akuko-action="${a}"][data-akuko-unit="${id}"]`), `${a} for ${id}`);
    }
    // an approved image with nothing of this page's to undo still offers a reopen and a note
    const reopen = p.d.querySelector('#p-bible [data-akuko-action="request-changes"][data-akuko-unit="char_narrator_portrait"]');
    assert.ok(reopen);
    assert.equal(reopen.textContent, 'Reopen · request changes');
    assert.ok(!p.d.querySelector('#p-bible [data-akuko-action="approve"][data-akuko-unit="char_narrator_portrait"]'), 'no second approve');
    p.close();
  });

  it('Request changes opens the composer where it was clicked; only Send writes one request-changes; the batch then leaves it out; Undo reverses it', async () => {
    const p = await boot({ host: 'B', project: proj() });
    const other = p.num('waiting-other');
    assert.equal(p.text('#p-bible [data-akuko-batch="bible"]'), 'Approve all bible entries (2)');
    click(p, '#p-bible [data-akuko-action="request-changes"][data-akuko-unit="loc_bedroom_plate"]');
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0, 'opening the composer writes nothing');
    assert.equal(p.d.querySelectorAll('#compose-text').length, 1, 'one composer, in the card that was clicked');
    assert.ok(p.d.querySelector('#p-bible form[data-form="compose"][data-id="loc_bedroom_plate"]'));
    assert.match(p.text('#p-bible form[data-form="compose"] [data-akuko-submit]'), /^Send back to akuko$/);
    // empty: refused by the page, nothing written
    fire(p, p.d.querySelector('#p-bible form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0);
    const ta = p.d.querySelector('#compose-text');
    ta.value = 'The window should be on the left, and the bed smaller.';
    ta.dispatchEvent(new p.w.Event('input', { bubbles: true }));
    fire(p, p.d.querySelector('#p-bible form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    const ds = JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as Decision[];
    assert.deepEqual(ds.map((d) => [d.action, d.unit, d.stage, d.text, d.view]), [['request-changes', 'loc_bedroom_plate', 'bible', 'The window should be on the left, and the bed smaller.', 'default-board@0.12']]);
    assert.equal(p.d.querySelectorAll('#compose-text').length, 0, 'the composer closed');
    assert.match(p.text('#p-bible'), /Location plate is sent back to akuko\./);
    assert.equal(p.num('waiting-other'), other - 1);
    // the batch never includes a unit sent back
    assert.equal(p.text('#p-bible [data-akuko-batch="bible"]'), 'Approve all bible entries (1)');
    click(p, '#p-bible [data-akuko-batch="bible"]');
    await p.tick();
    const listed = Array.from(p.d.querySelectorAll('#bp-box [data-akuko-batch-unit]')).map((e: any) => e.getAttribute('data-akuko-batch-unit'));
    assert.deepEqual(listed, ['char_officers']);
    assert.match(p.text('#bp-box .bp-skip'), /1 sent back/);
    click(p, '[data-act="batch-cancel"]');
    await p.tick();
    // Undo reverses exactly the send-back
    click(p, '#p-bible [data-akuko-action="undo"][data-akuko-unit="loc_bedroom_plate"]');
    await p.tick();
    const all = JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as (Decision & { undoes?: string })[];
    assert.equal(all.length, 2);
    assert.deepEqual([all[1]!.action, all[1]!.unit, all[1]!.undoes], ['undo', 'loc_bedroom_plate', ds[0]!.id]);
    assert.equal(p.num('waiting-other'), other);
    p.close();
  });

  it('a note on a bible image keeps its status; Cancel writes nothing', async () => {
    const p = await boot({ host: 'B', project: proj() });
    click(p, '#p-bible [data-akuko-action="note"][data-akuko-unit="char_oldman_turnaround"]');
    await p.tick();
    click(p, '#p-bible [data-act="c-cancel"]');
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0);
    assert.equal(p.d.querySelectorAll('#compose-text').length, 0);
    click(p, '#p-bible [data-akuko-action="note"][data-akuko-unit="char_oldman_turnaround"]');
    await p.tick();
    const ta = p.d.querySelector('#compose-text');
    ta.value = 'Keep the coat.';
    fire(p, p.d.querySelector('#p-bible form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    const [d] = JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as Decision[];
    assert.deepEqual([d?.action, d?.unit, d?.text], ['note', 'char_oldman_turnaround', 'Keep the coat.']);
    assert.match(p.text('#p-bible'), /Turnaround sheet is waiting for you/);
    p.close();
  });

  it('a request-changes on a bible image folds: the image goes to needs-rework with the person\'s words', async () => {
    const p = await boot({ host: 'B', project: proj() });
    click(p, '#p-bible [data-akuko-action="request-changes"][data-akuko-unit="loc_bedroom_plate"]');
    await p.tick();
    const ta = p.d.querySelector('#compose-text');
    ta.value = 'Darker, please.';
    fire(p, p.d.querySelector('#p-bible form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    const ds = JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as Decision[];
    p.close();
    const { project, report } = foldDecisions(proj() as unknown as AkukoProject, ds, { conformed: CONFORMED });
    assert.deepEqual(report.rejected, []);
    const a = project.assets.find((x) => x.id === 'loc_bedroom_plate')!;
    assert.equal(a.status, 'needs-rework');
    assert.ok(a.comments.some((c) => c.text === 'Darker, please.'));
  });
});

// ────────────────────────────────────────────────────────────────────────
// @0.9: AI quality flags (lib/state.md §Quality flags)
// ────────────────────────────────────────────────────────────────────────

describe('default board: AI quality flags (@0.9)', { timeout: 600_000 }, () => {
  // sc2_sh4 "Long slender neck" (flag_c0ffee00), sc4_sh2 "Near-photographic" (…01), char_oldman_turnaround
  // "Patch on cap" (…02), loc_bedroom_plate "Tom looks short" (…03): the E01 findings, from check-view's flagProject.
  const proj = (block = false) => {
    const q = flagProject(clone(FIXTURE) as unknown as AkukoProject) as any;
    if (block) q.assets.find((a: any) => a.id === 'char_oldman_turnaround').by_stage.bible.flags[0].severity = 'block';
    return q as Project;
  };
  const fire = (p: Page, el: any) => el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, view: p.w }));
  const ctl = (act: string, unit: string, flag: string) => `[data-akuko-action="${act}"][data-akuko-unit="${unit}"][data-akuko-flag="${flag}"]`;
  const all = (p: Page) => JSON.parse(JSON.stringify(p.w.akukoDecisions.all())) as (Decision & { flag?: string; undoes?: string })[];

  it('shows each open flag (badge, what is wrong, the file, the suggested change) and writes nothing on its own', async () => {
    const p = await boot({ host: 'B', project: proj() });
    const shotsWaiting = p.num('waiting-shots'), other = p.num('waiting-other');
    assert.equal(p.text('[data-akuko-field="shot"][data-akuko-unit="sc2_sh4"] .qf-badge'), '⚑ 1 open AI flag');
    assert.match(p.text('#bib-char_oldman .bib-h .qf-badge'), /⚑ 1/);
    const sec = p.d.querySelector('#p-bible [data-akuko-field="flags"][data-akuko-unit="char_oldman_turnaround"]');
    assert.ok(sec, 'the flag list sits with the image');
    const t = sec.textContent.replace(/\s+/g, ' ');
    assert.match(t, /Patch on cap; bible says plain cap/);
    assert.match(t, /Wardrobe \/ logo/);
    assert.match(t, /Looked at bible\/char_oldman_turnaround\.png/);
    assert.match(t, /Plain cap with no patch, logo or lettering\./);
    assert.match(t, /flagged by agent:check-view/);
    for (const a of ['request-changes', 'dismiss-flag', 'note']) assert.ok(p.d.querySelector('#p-bible ' + ctl(a, 'char_oldman_turnaround', 'flag_c0ffee02')), a);
    assert.equal(p.text('#p-bible ' + ctl('request-changes', 'char_oldman_turnaround', 'flag_c0ffee02')), 'Send back with this');
    assert.ok(p.d.querySelector('#det-sc2_sh4 ' + ctl('dismiss-flag', 'sc2_sh4', 'flag_c0ffee00')), 'the open shot lists its flag in the detail');
    // flags change no status and no count; nothing is written, nothing ticked
    await p.fire();
    assert.equal(p.w.akukoDecisions.all().length, 0);
    assert.equal(p.num('waiting-shots'), shotsWaiting);
    assert.equal(p.num('waiting-other'), other);
    assert.equal(p.d.querySelectorAll('input:checked').length, 0);
    p.close();
  });

  it('"Send back with this" opens the composer with the suggested change; only the submit writes one request-changes carrying the flag', async () => {
    const p = await boot({ host: 'B', project: proj() });
    click(p, '#p-bible ' + ctl('request-changes', 'char_oldman_turnaround', 'flag_c0ffee02'));
    await p.tick();
    assert.equal(p.w.akukoDecisions.all().length, 0, 'opening the composer writes nothing');
    assert.equal(p.d.querySelectorAll('#compose-text').length, 1);
    const ta = p.d.querySelector('#compose-text');
    assert.equal(ta.value, 'Plain cap with no patch, logo or lettering.');
    ta.value = 'Plain cap, no patch. Keep the brim worn.';
    ta.dispatchEvent(new p.w.Event('input', { bubbles: true }));
    fire(p, p.d.querySelector('[data-akuko-field="flags"] form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    const ds = all(p);
    assert.deepEqual(ds.map((d) => [d.action, d.unit, d.stage, d.text, d.flag, d.by, d.view]), [['request-changes', 'char_oldman_turnaround', 'bible', 'Plain cap, no patch. Keep the brim worn.', 'flag_c0ffee02', 'you', 'default-board@0.12']]);
    assert.match(p.text('#p-bible'), /Turnaround sheet is sent back to akuko\./);
    assert.ok(!p.d.querySelector(ctl('dismiss-flag', 'char_oldman_turnaround', 'flag_c0ffee02')), 'the flag is taken up: no longer open');
    p.close();
  });

  it('Dismiss writes one dismiss-flag (status unchanged); Undo writes one undo of it; Note writes a note and keeps the flag open', async () => {
    const p = await boot({ host: 'B', project: proj() });
    const other = p.num('waiting-other');
    click(p, '#p-bible ' + ctl('dismiss-flag', 'loc_bedroom_plate', 'flag_c0ffee03'));
    await p.tick();
    let ds = all(p);
    assert.deepEqual(ds.map((d) => [d.action, d.unit, d.stage, d.flag]), [['dismiss-flag', 'loc_bedroom_plate', 'bible', 'flag_c0ffee03']]);
    assert.equal(p.num('waiting-other'), other, 'a dismissal decides nothing about the image');
    assert.match(p.text('#p-bible'), /Dismissed: Tom looks short/);
    click(p, '#p-bible [data-act="flag-undo"][data-akuko-flag="flag_c0ffee03"]');
    await p.tick();
    ds = all(p);
    assert.deepEqual([ds[1]!.action, ds[1]!.unit, ds[1]!.undoes], ['undo', 'loc_bedroom_plate', ds[0]!.id]);
    assert.ok(p.d.querySelector('#p-bible ' + ctl('dismiss-flag', 'loc_bedroom_plate', 'flag_c0ffee03')), 'open again');
    click(p, '#p-bible ' + ctl('note', 'loc_bedroom_plate', 'flag_c0ffee03'));
    await p.tick();
    const ta = p.d.querySelector('#compose-text');
    assert.equal(ta.value, '', 'a note starts empty');
    ta.value = 'He is crouching here; fine.';
    fire(p, p.d.querySelector('[data-akuko-field="flags"] form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    ds = all(p);
    assert.deepEqual([ds[2]!.action, ds[2]!.text, ds[2]!.flag], ['note', 'He is crouching here; fine.', 'flag_c0ffee03']);
    assert.ok(p.d.querySelector(ctl('dismiss-flag', 'loc_bedroom_plate', 'flag_c0ffee03')), 'a note leaves the flag open');
    p.close();
  });

  it('a unit with an open block flag is left out of the batch, and says why; once dismissed it is back in', async () => {
    const p = await boot({ host: 'B', project: proj(true) });
    click(p, '#p-bible [data-akuko-batch="bible"]');
    await p.tick();
    let listed = Array.from(p.d.querySelectorAll('#bp-box [data-akuko-batch-unit]')).map((e: any) => e.getAttribute('data-akuko-batch-unit'));
    assert.ok(!listed.includes('char_oldman_turnaround'));
    assert.match(p.text('#bp-box .bp-skip'), /1 with an open block flag/);
    click(p, '[data-act="batch-cancel"]');
    await p.tick();
    click(p, '#p-bible ' + ctl('dismiss-flag', 'char_oldman_turnaround', 'flag_c0ffee02'));
    await p.tick();
    click(p, '#p-bible [data-akuko-batch="bible"]');
    await p.tick();
    listed = Array.from(p.d.querySelectorAll('#bp-box [data-akuko-batch-unit]')).map((e: any) => e.getAttribute('data-akuko-batch-unit'));
    assert.ok(listed.includes('char_oldman_turnaround'));
    p.close();
  });

  it('what the board writes folds: the send-back takes its flag up, the dismissal dismisses its flag; only the send-back moves a status', async () => {
    const p = await boot({ host: 'B', project: proj() });
    click(p, '#p-bible ' + ctl('request-changes', 'char_oldman_turnaround', 'flag_c0ffee02'));
    await p.tick();
    fire(p, p.d.querySelector('[data-akuko-field="flags"] form[data-form="compose"] [data-akuko-submit]'));
    await p.tick();
    click(p, '#p-bible ' + ctl('dismiss-flag', 'loc_bedroom_plate', 'flag_c0ffee03'));
    await p.tick();
    const ds = all(p);
    p.close();
    assert.equal(ds.length, 2);
    const { project, report } = foldDecisions(proj() as unknown as AkukoProject, ds as Decision[], { conformed: CONFORMED });
    assert.deepEqual(report.rejected, []);
    const ta = project.assets.find((a) => a.id === 'char_oldman_turnaround')!;
    const bp = project.assets.find((a) => a.id === 'loc_bedroom_plate')!;
    assert.equal(ta.status, 'needs-rework');
    assert.deepEqual([ta.by_stage!.bible!.flags![0]!.status, ta.by_stage!.bible!.flags![0]!.decision], ['accepted', ds[0]!.id]);
    assert.equal(bp.status, 'pending-review');
    assert.deepEqual([bp.by_stage!.bible!.flags![0]!.status, bp.by_stage!.bible!.flags![0]!.decision], ['dismissed', ds[1]!.id]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// @0.10: room for the shot list (resizable columns, compact header) and what the counts say
// ─────────────────────────────────────────────────────────────────────────

describe('default board @0.10: overtaken decisions, stage counts, columns, compact header', () => {
  const ui = (p: Page) => JSON.parse(p.w.localStorage.getItem('akuko-board:the-beating:ui') ?? '{}');
  const key = (p: Page, sel: string, k: string, shiftKey = false) => { p.d.querySelector(sel).dispatchEvent(new p.w.KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })); };

  it('an old decision akuko never folded, made before one it has folded on the same unit, no longer shows and is not copied again (E01: a character portrait)', async () => {
    const q = clone(FIXTURE);
    (q.shots.find((s) => s.id === 'sc2_sh4') as Shot).status = 'approved';
    const old = { id: uuid(30), action: 'request-changes', unit: 'sc2_sh4', stage: 'sketch', text: 'a', by: 'you', at: '2026-11-08T10:05:00Z', view: 'default-board@0.8' };
    const later = { id: uuid(31), action: 'approve', unit: 'sc2_sh4', stage: 'sketch', by: 'you', at: '2026-11-08T10:09:00Z', view: 'default-board@0.8' };
    const note = { id: uuid(32), action: 'note', unit: 'sc4_sh2', stage: 'sketch', text: 'closer', by: 'you', at: '2026-11-08T10:01:00Z', view: 'default-board@0.8' };
    q.decisions = [later];
    const p = await boot({ host: 'B', project: q, outbox: [old, later, note] });
    assert.equal(statusOf(p, 'sc2_sh4'), 'approved', 'the folded approval shows, not the older send-back');
    assert.match(p.text('[data-akuko-export]'), /\(1\)/, 'only the note is still to copy');
    const got: string[] = []; p.w.navigator.clipboard.writeText = async (t: string) => { got.push(t); };
    click(p, '[data-akuko-export]');
    await p.tick();
    assert.deepEqual((got[0] ?? '').trim().split('\n').map((l) => JSON.parse(l).id), [note.id]);
    assert.match(p.text('#toast'), /1 already in your project.*1 overtaken by a later decision, left out/);
    assert.equal(p.w.akukoDecisions.all().length, 3, 'nothing is deleted from the browser');
    p.close();
  });

  it('a decision made after the folded one still shows and is still copied', async () => {
    const q = clone(FIXTURE);
    (q.shots.find((s) => s.id === 'sc2_sh4') as Shot).status = 'approved';
    const later = { id: uuid(31), action: 'approve', unit: 'sc2_sh4', stage: 'sketch', by: 'you', at: '2026-11-08T10:09:00Z', view: 'default-board@0.8' };
    const after = { id: uuid(33), action: 'request-changes', unit: 'sc2_sh4', stage: 'sketch', text: 'darker', by: 'you', at: '2026-11-08T10:12:00Z', view: 'default-board@0.8' };
    q.decisions = [later];
    const p = await boot({ host: 'B', project: q, outbox: [later, after] });
    assert.equal(statusOf(p, 'sc2_sh4'), 'needs-rework');
    assert.match(p.text('[data-akuko-export]'), /\(1\)/);
    p.close();
  });

  it('the current stage counts its own units: 2 of 12 key frames approved reads 2/12, not the shots\' 12/12', async () => {
    const q = clone(FIXTURE) as any;
    for (const s of q.shots) s.status = 'approved';
    q.current_stage = 'keyframes';
    q.stages.keyframes = { state: 'in-progress' };
    q.pending_spend = [];
    q.assets.push(...q.shots.map((s: Shot, i: number) => ({ id: `${s.id}_keyframe`, stage: 'keyframes', status: i < 2 ? 'approved' : 'pending', comments: [], kind: 'keyframe', owner: s.id, tags: [] })));
    const p = await boot({ project: q });
    assert.match(p.text('[data-akuko-stage="keyframes"] .st-s'), /In progress · 2\/12 approved/);
    p.close();
    const r = await boot();
    assert.match(r.text('[data-akuko-stage="sketch"] .st-s'), /\d+\/12 approved/, 'a stage whose units are the shots still counts shots');
    r.close();
  });

  it('the column separators are focusable separators; the arrows resize, Enter resets, and the width is kept in the view settings', async () => {
    const p = await boot();
    for (const [id, ctl] of [['#split-a', 'script'], ['#split-b', 'rail']]) {
      const el = p.d.querySelector(id);
      assert.equal(el.getAttribute('role'), 'separator');
      assert.equal(el.getAttribute('aria-orientation'), 'vertical');
      assert.equal(el.getAttribute('tabindex'), '0');
      assert.equal(el.getAttribute('aria-controls'), ctl);
      assert.ok(!el.hasAttribute('data-akuko-action'), 'resizing decides nothing');
    }
    key(p, '#split-a', 'ArrowRight');
    await p.tick();
    assert.equal(typeof ui(p).cols.script, 'number', 'the script width is saved');
    assert.match(p.d.querySelector('#desk').getAttribute('style') ?? '', /--ak-w-script: \d+px/);
    key(p, '#split-b', 'ArrowLeft', true);
    await p.tick();
    assert.equal(typeof ui(p).cols.rail, 'number', 'the side panel width is saved');
    key(p, '#split-a', 'Enter');
    await p.tick();
    assert.equal(ui(p).cols.script, null, 'Enter resets to the default');
    assert.doesNotMatch(p.d.querySelector('#desk').getAttribute('style') ?? '', /--ak-w-script/);
    assert.equal(p.w.akukoDecisions.all().length, 0);
    p.close();
  });

  it('the header is compact on a short window; the toggle overrides it and is remembered', async () => {
    const p = await boot();
    assert.ok(p.w.innerHeight < 900);
    assert.equal(p.d.body.getAttribute('data-compact'), '1', 'a short window gets the compact header');
    const btn = p.d.querySelector('#head-btn');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    click(p, '#head-btn');
    await p.tick();
    assert.equal(p.d.body.hasAttribute('data-compact'), false);
    assert.equal(p.d.querySelector('#head-btn').getAttribute('aria-pressed'), 'false');
    assert.equal(ui(p).head, 'full');
    assert.equal(p.w.akukoDecisions.all().length, 0);
    p.close();
  });
});
