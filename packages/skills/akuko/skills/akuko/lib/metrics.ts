/**
 * akuko — project metrics: an append-only `metrics.jsonl` beside `akuko.json`.
 *
 * One JSON object per line. The numbers behind the production report
 * (`scripts/production-report.ts`): time per stage, review rounds per unit,
 * paid spend, regenerations, cap hits and renders. Metrics stay out of
 * `akuko.json` (no schema change) and out of the way: every write here is best
 * effort and never throws, so a read-only or locked `metrics.jsonl` can't stop
 * an action. Nothing in an event names a person: decisions carry a unit, a
 * verdict and a round, never `by`.
 *
 * Spend is read, never written: spend events are derived from the ledger
 * (`spend/ledger.ts` owns it). Decision events are derived from the folded
 * `decisions[]`. Both are deduplicated by `eventKey`, so syncing twice, or from
 * two hosts, never double counts.
 *
 *   node --experimental-strip-types lib/metrics.ts record <projectDir> <kind> [--stage s] [--host B] [--unit u] [--verdict v] [--round n] [--job j] [--usd n] [--capped] [--what w] [--seconds n]
 *   node --experimental-strip-types lib/metrics.ts sync <projectDir>
 */

import { existsSync, readFileSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listUnits, type AkukoProject, type Decision } from '../schema/akuko-project.ts';

export const METRICS_FILE = 'metrics.jsonl';

export type MetricHost = 'A' | 'B' | 'C';

export type MetricEvent =
  | { t: string; kind: 'stage-start' | 'stage-end'; stage: string; host: MetricHost }
  | { t: string; kind: 'decision'; unit: string; verdict: 'approve' | 'revise' | 'reject'; round: number }
  | { t: string; kind: 'spend'; job: string; usd: number; capped: boolean }
  | { t: string; kind: 'render'; what: 'roughcut' | 'preview' | 'export'; seconds: number };

const HOSTS = new Set(['A', 'B', 'C']);
const VERDICTS = new Set(['approve', 'revise', 'reject']);
const WHATS = new Set(['roughcut', 'preview', 'export']);
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** True for an object shaped like one of the four events. */
export function isMetricEvent(v: unknown): v is MetricEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  if (!str(e.t) || Number.isNaN(Date.parse(e.t))) return false;
  switch (e.kind) {
    case 'stage-start':
    case 'stage-end': return str(e.stage) && HOSTS.has(e.host as string);
    case 'decision': return str(e.unit) && VERDICTS.has(e.verdict as string) && Number.isInteger(e.round) && (e.round as number) >= 1;
    case 'spend': return str(e.job) && num(e.usd) && typeof e.capped === 'boolean';
    case 'render': return WHATS.has(e.what as string) && num(e.seconds);
    default: return false;
  }
}

/** What makes two events the same fact. Sync uses it so nothing is recorded twice. */
export function eventKey(e: MetricEvent): string {
  switch (e.kind) {
    case 'stage-start':
    case 'stage-end': return `${e.kind}|${e.stage}|${e.t}`;
    case 'decision': return `decision|${e.unit}|${e.verdict}|${e.round}|${e.t}`;
    case 'spend': return `spend|${e.job}`;
    case 'render': return `render|${e.what}|${e.seconds}|${e.t}`;
  }
}

/** Parse a metrics file's text. Lines that aren't a valid event are counted, not thrown. */
export function parseMetrics(text: string): { events: MetricEvent[]; invalid: number } {
  const events: MetricEvent[] = [];
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (isMetricEvent(v)) events.push(v);
      else invalid++;
    } catch { invalid++; }
  }
  return { events, invalid };
}

/** Every event in `<dir>/metrics.jsonl`; a missing or unreadable file is an empty list. */
export async function readMetrics(dir: string): Promise<{ events: MetricEvent[]; invalid: number }> {
  try {
    return parseMetrics(await readFile(join(dir, METRICS_FILE), 'utf8'));
  } catch { return { events: [], invalid: 0 }; }
}

/**
 * Append events, one line each. Never throws and never blocks an action:
 * returns false when the file couldn't be written (read-only, locked, no
 * folder). Invalid events are dropped.
 */
export async function appendMetrics(dir: string, events: MetricEvent[]): Promise<boolean> {
  try {
    const good = events.filter(isMetricEvent);
    if (good.length === 0) return true;
    await appendFile(join(dir, METRICS_FILE), good.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8');
    return true;
  } catch { return false; }
}

// ─────────────────────────────────────────────────────────────────────────
// Derived events (read-only over the project)
// ─────────────────────────────────────────────────────────────────────────

const NOTICE_PREFIX = 'Not applied: ';
const ACTIVE = new Set(['in-progress', 'waiting-spend', 'in-review', 'approved']);

const byTime = (a: Pick<Decision, 'at' | 'id'>, b: Pick<Decision, 'at' | 'id'>): number =>
  Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Decision events from the folded `decisions[]`: approve, request-changes
 * (a revise) and decline-spend (a reject). `round` is the review round the
 * decision closed, 1 + the send-backs the same unit already had at that stage.
 * Notes, dismissals and spend approvals aren't review rounds. Decisions folding
 * refused (a "Not applied:" notice names them) and decisions undone are left out.
 */
export function decisionEvents(p: AkukoProject): MetricEvent[] {
  const refused = new Set<string>();
  for (const { unit } of listUnits(p)) {
    for (const c of unit.comments) if (c.decision && c.text.startsWith(NOTICE_PREFIX)) refused.add(c.decision);
  }
  const live = p.decisions.filter((d) => !refused.has(d.id)).sort(byTime);
  const undone = new Set(live.filter((d) => d.action === 'undo').map((d) => (d as Extract<Decision, { action: 'undo' }>).undoes));
  const sends = new Map<string, number>();
  const out: MetricEvent[] = [];
  for (const d of live) {
    if (undone.has(d.id)) continue;
    const key = `${d.unit}|${d.stage}`;
    if (d.action === 'approve') out.push({ t: d.at, kind: 'decision', unit: d.unit, verdict: 'approve', round: (sends.get(key) ?? 0) + 1 });
    else if (d.action === 'request-changes') {
      out.push({ t: d.at, kind: 'decision', unit: d.unit, verdict: 'revise', round: (sends.get(key) ?? 0) + 1 });
      sends.set(key, (sends.get(key) ?? 0) + 1);
    } else if (d.action === 'decline-spend') out.push({ t: d.at, kind: 'decision', unit: d.unit, verdict: 'reject', round: 1 });
  }
  return out;
}

/**
 * Spend events from the ledger: one per settled entry (done, failed, cancelled),
 * at the money it really cost. `capped` is true on the entry that brought what
 * has been spent up to the cap. Entries still `submitted` aren't spend yet.
 */
export function spendEvents(p: AkukoProject): MetricEvent[] {
  const cap = p.budget?.cap ?? null;
  let running = 0;
  const out: MetricEvent[] = [];
  for (const e of p.ledger) {
    if (e.status === 'submitted') continue;
    const usd = e.actual ?? 0;
    running += usd;
    out.push({ t: e.ts, kind: 'spend', job: e.id ?? `${e.job ?? 'job'}.${e.unit}`, usd, capped: cap !== null && cap > 0 && usd > 0 && running >= cap - 1e-9 });
  }
  return out;
}

/** Stage events needed to match the project's stage states, given the events already recorded. */
export function stageEvents(p: AkukoProject, recorded: MetricEvent[], host: MetricHost, now: string): MetricEvent[] {
  const out: MetricEvent[] = [];
  for (const [stage, rec] of Object.entries(p.stages)) {
    let last: string | undefined;
    for (const e of recorded) if ((e.kind === 'stage-start' || e.kind === 'stage-end') && e.stage === stage) last = e.kind;
    if (!ACTIVE.has(rec.state)) continue;
    if (rec.state === 'approved') {
      if (last === 'stage-end') continue; // already closed
      if (last !== 'stage-start') out.push({ t: now, kind: 'stage-start', stage, host });
      out.push({ t: now, kind: 'stage-end', stage, host });
    } else if (last !== 'stage-start') out.push({ t: now, kind: 'stage-start', stage, host });
  }
  return out;
}

/** Events the project implies (decisions and spend), deduplicated against `recorded`. */
export function missingEvents(p: AkukoProject, recorded: MetricEvent[], opts: { host?: MetricHost; now?: string } = {}): MetricEvent[] {
  const seen = new Set(recorded.map(eventKey));
  const fresh = [...spendEvents(p), ...decisionEvents(p)].filter((e) => {
    const k = eventKey(e);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return [...fresh, ...stageEvents(p, recorded, opts.host ?? 'B', opts.now ?? new Date().toISOString())];
}

/**
 * Bring `metrics.jsonl` up to date with a project: spend from the ledger,
 * decisions from the fold, stage start and end from the stage states. Call it
 * after a fold or before a report. Best effort: returns what it added and
 * whether the write worked; it never throws.
 */
export async function syncMetrics(dir: string, p: AkukoProject, opts: { host?: MetricHost; now?: string } = {}): Promise<{ added: MetricEvent[]; wrote: boolean }> {
  try {
    const { events } = await readMetrics(dir);
    const added = missingEvents(p, events, opts);
    return { added, wrote: await appendMetrics(dir, added) };
  } catch { return { added: [], wrote: false }; }
}

// ─────────────────────────────────────────────────────────────────────────
// Aggregates (what the report shows)
// ─────────────────────────────────────────────────────────────────────────

export interface StageTime { stage: string; hours: number; runs: number; open: boolean }
export interface UnitRounds { unit: string; rounds: number; revisions: number; approved: boolean }

export interface MetricsSummary {
  as_of: string | null;
  finished_minutes: number | null;
  total_usd: number;
  usd_per_finished_minute: number | null;
  stages: StageTime[];
  units: UnitRounds[];
  avg_rounds: number | null;
  regenerations: number;
  spend_events: number;
  cap_hits: number;
  declined: number;
  renders: { what: string; count: number; seconds: number }[];
}

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Summarise events. `finishedSeconds` is the length of the finished film; when
 * absent, the latest `export` render's length stands in. Open stage runs count
 * up to the latest event (`as_of`).
 * Regenerations: spend events beyond the first for one unit, where a ledger id
 * `<job>.<unit>.<attempt>` groups its retries.
 */
export function summarize(events: MetricEvent[], opts: { finishedSeconds?: number | null } = {}): MetricsSummary {
  const sorted = [...events].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const asOfMs = sorted.length ? Date.parse(sorted[sorted.length - 1]!.t) : null;

  const stageMap = new Map<string, StageTime>();
  const starts = new Map<string, number>();
  for (const e of sorted) {
    if (e.kind !== 'stage-start' && e.kind !== 'stage-end') continue;
    const rec = stageMap.get(e.stage) ?? { stage: e.stage, hours: 0, runs: 0, open: false };
    stageMap.set(e.stage, rec);
    if (e.kind === 'stage-start') {
      if (!starts.has(e.stage)) { starts.set(e.stage, Date.parse(e.t)); rec.runs++; }
    } else if (starts.has(e.stage)) {
      rec.hours += (Date.parse(e.t) - starts.get(e.stage)!) / 3.6e6;
      starts.delete(e.stage);
    }
  }
  for (const [stage, from] of starts) {
    const rec = stageMap.get(stage)!;
    rec.hours += ((asOfMs ?? from) - from) / 3.6e6;
    rec.open = true;
  }

  const unitMap = new Map<string, UnitRounds>();
  let declined = 0;
  for (const e of sorted) {
    if (e.kind !== 'decision') continue;
    if (e.verdict === 'reject') { declined++; continue; }
    const u = unitMap.get(e.unit) ?? { unit: e.unit, rounds: 0, revisions: 0, approved: false };
    unitMap.set(e.unit, u);
    u.rounds = Math.max(u.rounds, e.round);
    if (e.verdict === 'revise') u.revisions++;
    else u.approved = true;
  }
  const units = [...unitMap.values()].sort((a, b) => a.unit.localeCompare(b.unit));

  const spends = sorted.filter((e): e is Extract<MetricEvent, { kind: 'spend' }> => e.kind === 'spend');
  const total = spends.reduce((s, e) => s + Math.round(e.usd * 1e6), 0) / 1e6;
  const groups = new Set(spends.map((e) => e.job.replace(/\.\d+$/, '')));

  const renders = new Map<string, { what: string; count: number; seconds: number }>();
  let exported: number | null = null;
  for (const e of sorted) {
    if (e.kind !== 'render') continue;
    const r = renders.get(e.what) ?? { what: e.what, count: 0, seconds: 0 };
    renders.set(e.what, r);
    r.count++;
    r.seconds = round6(r.seconds + e.seconds);
    if (e.what === 'export') exported = e.seconds;
  }

  const seconds = opts.finishedSeconds ?? exported;
  const minutes = seconds && seconds > 0 ? seconds / 60 : null;
  return {
    as_of: asOfMs === null ? null : new Date(asOfMs).toISOString(),
    finished_minutes: minutes === null ? null : round6(minutes),
    total_usd: total,
    usd_per_finished_minute: minutes === null ? null : round6(total / minutes),
    stages: [...stageMap.values()].map((s) => ({ ...s, hours: round6(s.hours) })),
    units,
    avg_rounds: units.length ? round6(units.reduce((s, u) => s + u.rounds, 0) / units.length) : null,
    regenerations: spends.length - groups.size,
    spend_events: spends.length,
    cap_hits: spends.filter((e) => e.capped).length,
    declined,
    renders: [...renders.values()],
  };
}

/** Seconds of finished film in a project: approved, not removed shots with a duration. Null when none say. */
export function finishedSeconds(p: AkukoProject): number | null {
  const total = listUnits(p, { includeRemoved: false })
    .filter((r) => r.kind === 'shot' && r.unit.status === 'approved')
    .reduce((s, r) => s + ((r.unit as { duration_s?: number }).duration_s ?? 0), 0);
  return total > 0 ? total : null;
}

// ─────────────────────────────────────────────────────────────────────────
// Command line
// ─────────────────────────────────────────────────────────────────────────

function flags(argv: string[]): { pos: string[]; opt: Record<string, string> } {
  const pos: string[] = [];
  const opt: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    opt[a.slice(2)] = a === '--capped' ? 'true' : argv[++i] ?? '';
  }
  return { pos, opt };
}

export async function main(argv: string[]): Promise<number> {
  const { pos, opt } = flags(argv);
  const [cmd, dir, kind] = pos;
  if (cmd === 'sync' && dir) {
    const file = join(dir, 'akuko.json');
    if (!existsSync(file)) { console.error(`no akuko.json in ${dir}`); return 2; }
    const { AkukoProjectSchema } = await import('../schema/akuko-project.ts');
    const r = await syncMetrics(dir, AkukoProjectSchema.parse(JSON.parse(readFileSync(file, 'utf8'))));
    console.log(JSON.stringify({ added: r.added.length, wrote: r.wrote }));
    return 0; // a metrics write never fails the command
  }
  if (cmd === 'record' && dir && kind) {
    const t = opt.t ?? new Date().toISOString();
    const host = (opt.host ?? 'B') as MetricHost;
    const ev: unknown =
      kind === 'stage-start' || kind === 'stage-end' ? { t, kind, stage: opt.stage, host }
      : kind === 'decision' ? { t, kind, unit: opt.unit, verdict: opt.verdict, round: Number(opt.round ?? 1) }
      : kind === 'spend' ? { t, kind, job: opt.job, usd: Number(opt.usd ?? 0), capped: opt.capped === 'true' }
      : kind === 'render' ? { t, kind, what: opt.what, seconds: Number(opt.seconds) }
      : null;
    if (!isMetricEvent(ev)) { console.error('not a valid metrics event; nothing recorded'); return 2; }
    console.log(JSON.stringify({ wrote: await appendMetrics(dir, [ev]) }));
    return 0;
  }
  console.error('usage: metrics.ts sync <projectDir> | record <projectDir> <stage-start|stage-end|decision|spend|render> [--stage …]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
