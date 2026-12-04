// akuko — project metrics: events, derivation from the ledger and decisions, the
// summary against a hand count, and a metrics file that can't be written.

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { AkukoProjectSchema, defaultStages, type AkukoProject, type Decision } from '../schema/akuko-project.ts';
import { tinyProject } from '../providers/__fixtures__/fake-host.ts';
import { serializeProject } from '../hosts/local.ts';
import { main as report } from '../scripts/production-report.ts';
import {
  METRICS_FILE, appendMetrics, decisionEvents, eventKey, finishedSeconds, isMetricEvent, missingEvents, parseMetrics,
  readMetrics, spendEvents, stageEvents, summarize, syncMetrics, type MetricEvent,
} from './metrics.ts';

const tmp: string[] = [];
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'akuko-metrics-')); tmp.push(d); return d; };
after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

const at = (hm: string): string => `2026-11-07T${hm}:00Z`;
const entry = (id: string, unit: string, ts: string, actual: number, status: 'done' | 'failed' = 'done') =>
  ({ id, ts, provider: 'p', unit, job: id.split('.')[0]!, estimate: actual, actual, status });
const dec = (action: string, unit: string, time: string, extra: Record<string, unknown> = {}): Decision =>
  ({ id: randomUUID(), action, unit, stage: 'sketch', by: 'you', at: at(time), view: 'default-board@0.1', ...(action === 'request-changes' ? { text: 'again' } : {}), ...extra }) as Decision;

/** 20 s + 40 s of finished shots = 1 finished minute; 0.90 spent over 4 paid calls (2 regenerations: a re-render and a retry), cap 0.90. */
function fixture(): AkukoProject {
  const base = tinyProject();
  return AkukoProjectSchema.parse({
    ...base,
    shots: base.shots.map((s, i) => ({ ...s, duration_s: i === 0 ? 20 : 40, ...(i === 0 ? { treatment: 'still' as const } : {}) })),
    assets: [
      ...base.assets,
      { id: 'sc1_sh1_keyframe', stage: 'keyframes', status: 'approved', kind: 'keyframe', owner: 'sc1_sh1' },
      { id: 'sc1_sh2_keyframe', stage: 'keyframes', status: 'approved', kind: 'keyframe', owner: 'sc1_sh2' },
      { id: 'sc1_sh2_clip', stage: 'motion', status: 'approved', kind: 'clip', owner: 'sc1_sh2' },
    ],
    budget: { cap: 0.9, currency: 'USD', spent: 0.8 },
    ledger: [
      entry('job1.sc1_sh1.1', 'sc1_sh1', at('10:00'), 0.3),
      entry('job1.sc1_sh1.2', 'sc1_sh1', at('10:05'), 0.3),
      entry('job1.sc1_sh2.1', 'sc1_sh2', at('10:10'), 0.2),
      entry('job2.sc1_sh2.1', 'sc1_sh2', at('10:15'), 0.1, 'failed'),
      { id: 'job3.sc1_sh2.1', ts: at('10:20'), provider: 'p', unit: 'sc1_sh2', job: 'job3', estimate: 5, status: 'submitted' },
    ],
    decisions: [
      dec('request-changes', 'sc1_sh1', '12:00'),
      dec('note', 'sc1_sh1', '12:05', { text: 'hm' }),
      dec('request-changes', 'sc1_sh1', '12:10'),
      dec('approve', 'sc1_sh1', '12:20'),
      dec('approve', 'sc1_sh2', '12:30'),
      dec('approve', 'char_n', '12:30', { stage: 'bible' }),
    ],
  });
}

const stageLog: MetricEvent[] = [
  { t: at('08:00'), kind: 'stage-start', stage: 'sketch', host: 'B' },
  { t: at('09:00'), kind: 'stage-end', stage: 'sketch', host: 'B' },
  { t: at('09:00'), kind: 'stage-start', stage: 'keyframes', host: 'B' },
  { t: at('11:30'), kind: 'stage-end', stage: 'keyframes', host: 'B' },
  { t: at('12:00'), kind: 'stage-start', stage: 'keyframes', host: 'B' }, // reopened, still open at the last event
];

describe('metrics events', () => {
  it('accepts the four event shapes and nothing else', () => {
    assert.ok(isMetricEvent({ t: at('10:00'), kind: 'render', what: 'export', seconds: 60 }));
    assert.ok(!isMetricEvent({ t: at('10:00'), kind: 'render', what: 'zip', seconds: 60 }));
    assert.ok(!isMetricEvent({ t: 'soon', kind: 'spend', job: 'j', usd: 1, capped: false }));
    assert.ok(!isMetricEvent({ t: at('10:00'), kind: 'decision', unit: 'u', verdict: 'approve', round: 0 }));
  });

  it('skips bad lines instead of failing', () => {
    const r = parseMetrics(`${JSON.stringify(stageLog[0])}\nnot json\n{"kind":"x"}\n\n`);
    assert.equal(r.events.length, 1);
    assert.equal(r.invalid, 2);
  });
});

describe('derived events', () => {
  it('derives settled spend from the ledger, flags the call that reached the cap, ignores in-flight', () => {
    const s = spendEvents(fixture());
    assert.deepEqual(s.map((e) => e.kind === 'spend' && [e.job, e.usd, e.capped]), [
      ['job1.sc1_sh1.1', 0.3, false], ['job1.sc1_sh1.2', 0.3, false], ['job1.sc1_sh2.1', 0.2, false], ['job2.sc1_sh2.1', 0.1, true],
    ]);
  });

  it('numbers review rounds per unit, skipping notes', () => {
    const d = decisionEvents(fixture()).map((e) => e.kind === 'decision' && [e.unit, e.verdict, e.round]).sort((a, b) => String(a).localeCompare(String(b)));
    assert.deepEqual(d, [
      ['char_n', 'approve', 1], ['sc1_sh1', 'approve', 3], ['sc1_sh1', 'revise', 1], ['sc1_sh1', 'revise', 2], ['sc1_sh2', 'approve', 1],
    ]);
  });

  it('leaves out a decision folding refused, and marks an undone one retracted', () => {
    const p = fixture();
    const a = dec('approve', 'sc1_sh2', '13:00');
    const refused = dec('approve', 'sc1_sh2', '13:10');
    p.decisions.push(a, dec('undo', 'sc1_sh2', '13:05', { undoes: a.id }), refused);
    p.shots[1]!.comments.push({ ts: at('13:10'), stage: 'sketch', author: 'agent', text: 'Not applied: not from a person', decision: refused.id });
    const extra = decisionEvents(p).filter((e) => e.kind === 'decision' && e.unit === 'sc1_sh2');
    assert.equal(extra.length, 2, 'the original approve and the one later undone; the refused one is gone');
    assert.deepEqual(decisionEvents(p).filter((e) => e.kind === 'decision-undone').map((e) => e.kind === 'decision-undone' && e.id), [a.id]);
    assert.equal(summarize(decisionEvents(p)).units.find((u) => u.unit === 'sc1_sh2')!.rounds, 1);
  });

  it('closes a run left open when the stage goes back to locked', () => {
    const open: MetricEvent[] = [{ t: at('09:00'), kind: 'stage-start', stage: 'keyframes', host: 'B' }];
    const p = { ...fixture(), stages: { ...defaultStages(), keyframes: { state: 'locked' as const } } };
    assert.deepEqual(stageEvents(p, open, 'B', at('10:00')), [{ t: at('10:00'), kind: 'stage-end', stage: 'keyframes', host: 'B' }]);
  });

  it('shows a stage first seen already approved as before metrics, not 0 h', () => {
    const p = { ...fixture(), stages: { ...defaultStages(), sketch: { state: 'approved' as const } } };
    const s = summarize(stageEvents(p, [], 'B', at('14:00')));
    assert.deepEqual(s.stages, [{ stage: 'sketch', hours: 0, runs: 0, open: false, before_metrics: true }]);
  });

  it('opens and closes stage runs from stage states, once', () => {
    const p = { ...fixture(), stages: { ...defaultStages(), sketch: { state: 'approved' as const }, keyframes: { state: 'in-review' as const } } };
    const first = stageEvents(p, [], 'B', at('14:00'));
    assert.deepEqual(first.map((e) => e.kind === 'stage-start' || e.kind === 'stage-end' ? `${e.kind}:${e.stage}` : ''), ['stage-end:sketch', 'stage-start:keyframes'], 'a stage first seen approved has no start');
    assert.deepEqual(stageEvents(p, first, 'B', at('15:00')), []);
  });
});

describe('decision events stay right across syncs', () => {
  const base = tinyProject();
  const proj = (decisions: Decision[]) => AkukoProjectSchema.parse({ ...base, decisions });
  const sync = (p: AkukoProject, log: MetricEvent[], now: string) => [...log, ...missingEvents(p, log, { now })];

  it('a late-arriving earlier send-back is not recorded twice', () => {
    const late = dec('request-changes', 'sc1_sh2', '11:00');
    const on = dec('request-changes', 'sc1_sh2', '12:00');
    let log = sync(proj([on]), [], at('12:01'));
    log = sync(proj([on, late]), log, at('12:02'));
    assert.equal(log.filter((e) => e.kind === 'decision').length, 2);
    const u = summarize(log).units.find((x) => x.unit === 'sc1_sh2')!;
    assert.equal(u.revisions, 2);
    assert.equal(u.rounds, 2);
  });

  it('an undo folded in a later sync retracts the decision', () => {
    const approve = dec('approve', 'sc1_sh1', '12:00');
    let log = sync(proj([approve]), [], at('12:01'));
    assert.equal(summarize(log).units[0]!.approved, true);
    log = sync(proj([approve, dec('undo', 'sc1_sh1', '12:30', { undoes: approve.id })]), log, at('12:31'));
    assert.equal(summarize(log).units.length, 0, 'the undone approve no longer counts');
  });

  it('numbers rounds again after an undo: the undone send-back is not a round', () => {
    const d1 = dec('request-changes', 'sc1_sh1', '12:00');
    let log = sync(proj([d1]), [], at('12:01'));
    log = sync(proj([d1, dec('undo', 'sc1_sh1', '12:30', { undoes: d1.id }), dec('request-changes', 'sc1_sh1', '13:00')]), log, at('13:01'));
    const u = summarize(log).units.find((x) => x.unit === 'sc1_sh1')!;
    assert.equal(u.revisions, 1);
    assert.equal(u.rounds, 1);
  });

  it('an undo of an undo brings the decision back (one round)', () => {
    const d1 = dec('approve', 'sc1_sh1', '12:00');
    const u1 = dec('undo', 'sc1_sh1', '12:10', { undoes: d1.id });
    const u2 = dec('undo', 'sc1_sh1', '12:20', { undoes: u1.id });
    let log = sync(proj([d1, u1]), [], at('12:11'));
    assert.equal(summarize(log).units.length, 0);
    log = sync(proj([d1, u1, u2]), log, at('12:21'));
    const u = summarize(log).units.find((x) => x.unit === 'sc1_sh1')!;
    assert.deepEqual([u.rounds, u.approved], [1, true]);
    assert.equal(summarize(decisionEvents(proj([d1, u1, u2]))).units[0]!.approved, true, 'same from a single read');
  });

  it('ledger entries without an id do not collapse into one spend event', () => {
    const e = (ts: string) => ({ ts, provider: 'p', unit: 'sc1_sh1', job: 'j', estimate: 0.1, actual: 0.1, status: 'done' as const });
    const p = AkukoProjectSchema.parse({ ...base, budget: { cap: 5, currency: 'USD', spent: 0.2 }, ledger: [e(at('10:00')), e(at('10:00'))] });
    assert.equal(new Set(spendEvents(p).map(eventKey)).size, 2);
  });
});

describe('stage time after a reopen', () => {
  it('a stage first seen finished shows real hours once it reopens', () => {
    const log: MetricEvent[] = [
      { t: at('09:00'), kind: 'stage-end', stage: 'sketch', host: 'B' },
      { t: at('10:00'), kind: 'stage-start', stage: 'sketch', host: 'B' },
      { t: at('12:00'), kind: 'stage-end', stage: 'sketch', host: 'B' },
    ];
    assert.deepEqual(summarize(log).stages, [{ stage: 'sketch', hours: 2, runs: 1, open: false, before_metrics: false }]);
  });
});

describe('finished seconds', () => {
  it('counts a shot only when its final picture is approved (clip for a clip shot, else key frame)', () => {
    assert.equal(finishedSeconds(fixture()), 60);
    const p = fixture();
    p.assets.find((a) => a.id === 'sc1_sh2_clip')!.status = 'pending-review';
    assert.equal(finishedSeconds(p), 20, 'sc1_sh2 has a clip that is not approved, so its approved key frame is not enough');
    const idle = fixture();
    idle.shots[1]!.treatment = 'still';
    assert.equal(finishedSeconds(idle), 60, 'a still shot is finished by its key frame, though an idle clip unit is kept');
    const sketchOnly = tinyProject({ shots: tinyProject().shots.map((s) => ({ ...s, duration_s: 30 })) });
    assert.equal(finishedSeconds(sketchOnly), null, 'approved sketches alone are not a finished film');
  });
});

describe('summary matches a hand count', () => {
  const p = fixture();
  const s = summarize([...stageLog, ...spendEvents(p), ...decisionEvents(p)], { finishedSeconds: finishedSeconds(p) });

  it('cost per finished minute', () => {
    assert.equal(s.finished_minutes, 1);
    assert.equal(s.total_usd, 0.9);
    assert.equal(s.usd_per_finished_minute, 0.9);
  });
  it('hours per stage', () => {
    const by = Object.fromEntries(s.stages.map((x) => [x.stage, x]));
    assert.equal(by.sketch!.hours, 1);
    assert.equal(by.keyframes!.hours, 3, '2.5 h closed + 0.5 h open up to the last event');
    assert.equal(by.keyframes!.runs, 2);
    assert.equal(by.keyframes!.open, true);
  });
  it('review rounds per unit', () => {
    assert.deepEqual(s.units.map((u) => [u.unit, u.rounds, u.revisions]), [['char_n', 1, 0], ['sc1_sh1', 3, 2], ['sc1_sh2', 1, 0]]);
    assert.equal(s.avg_rounds, 1.666667);
  });
  it('regenerations and cap hits', () => {
    assert.equal(s.spend_events, 4);
    assert.equal(s.regenerations, 2, '4 calls for 2 units');
    assert.equal(s.cap_hits, 1);
  });
  it('uses an export render when the project has no shot lengths', () => {
    const r = summarize([{ t: at('10:00'), kind: 'render', what: 'export', seconds: 120 }, { t: at('10:01'), kind: 'spend', job: 'x.u.1', usd: 3, capped: false }]);
    assert.equal(r.finished_minutes, 2);
    assert.equal(r.usd_per_finished_minute, 1.5);
  });
  it('prefers the latest export render over the shots', () => {
    const r = summarize([{ t: at('10:00'), kind: 'render', what: 'export', seconds: 120 }], { finishedSeconds: 60 });
    assert.equal(r.finished_minutes, 2);
  });
});

describe('writing metrics never fails an action', () => {
  it('appends events and reads them back', async () => {
    const dir = scratch();
    assert.equal(await appendMetrics(dir, stageLog), true);
    assert.equal((await readMetrics(dir)).events.length, 5);
  });

  it('sync is idempotent', async () => {
    const dir = scratch();
    const p = fixture();
    const a = await syncMetrics(dir, p, { now: at('14:00') });
    const b = await syncMetrics(dir, p, { now: at('15:00') });
    assert.equal(a.wrote, true);
    assert.equal(b.added.length, 0);
    assert.equal(a.added.filter((e) => e.kind === 'spend').length, 4);
  });

  it('returns false, not an error, for a read-only metrics.jsonl', async () => {
    const dir = scratch();
    const f = join(dir, METRICS_FILE);
    writeFileSync(f, '');
    chmodSync(f, 0o444);
    const ok = await appendMetrics(dir, stageLog);
    const sync = await syncMetrics(dir, fixture());
    chmodSync(f, 0o644);
    if (process.platform === 'win32' || process.getuid?.() !== 0) {
      assert.equal(ok, false);
      assert.equal(sync.wrote, false);
    }
  });

  it('returns false for a metrics path that cannot be a file, and a missing folder', async () => {
    const dir = scratch();
    mkdirSync(join(dir, METRICS_FILE));
    assert.equal(await appendMetrics(dir, stageLog), false);
    assert.equal((await readMetrics(dir)).events.length, 0);
    assert.equal(await appendMetrics(join(dir, 'nope', 'deeper'), stageLog), false);
    assert.deepEqual((await syncMetrics(join(dir, 'nope'), fixture())).wrote, false);
  });
});

describe('production report', () => {
  it('renders the numbers from a project folder, with metrics.jsonl unwritable', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'akuko.json'), serializeProject(fixture()));
    mkdirSync(join(dir, METRICS_FILE)); // cannot be written: the report must still come out
    const out = join(dir, 'report.html');
    assert.equal(await report(['--project', dir, '--out', out]), 0);
    const html = readFileSync(out, 'utf8');
    assert.match(html, /0\.90 USD<\/b><span>cost per finished minute/);
    assert.match(html, /1\.67<\/b><span>review rounds per unit/);
    assert.match(html, /<b>2<\/b><span>regenerations/);
    assert.match(html, /<b>1<\/b><span>cap hits/);
    assert.doesNotMatch(html, /<script|https?:\/\//);
    assert.doesNotMatch(html, /you</, 'no person identifiers: roles only');
  });

  it('missingEvents covers an empty log', () => {
    assert.ok(missingEvents(fixture(), [], { now: at('14:00') }).length >= 9);
  });
});
