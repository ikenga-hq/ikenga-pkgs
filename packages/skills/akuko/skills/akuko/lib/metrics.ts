/**
 * akuko - project metrics: an append-only `metrics.jsonl` beside `akuko.json`.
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
 * `decisions[]` and keyed on the decision's id, so a late-arriving decision
 * or a re-sync never duplicates one. An undo appends a `decision-undone`
 * event; the summary drops retracted decisions and numbers the rounds again
 * from what is left. Events are deduplicated by `eventKey`, so syncing twice,
 * or from two hosts, never double counts.
 *
 *   node --experimental-strip-types lib/metrics.ts record <projectDir> <kind> [--stage s] [--host B] [--unit u] [--verdict v] [--round n] [--job j] [--usd n] [--capped] [--what w] [--seconds n]
 *   node --experimental-strip-types lib/metrics.ts sync <projectDir>
 */

import { existsSync, readFileSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wantsClip } from '../motion/treatment.ts';
import { listUnits, type AkukoProject, type Decision, type Shot } from '../schema/akuko-project.ts';

export const METRICS_FILE = 'metrics.jsonl';

export type MetricHost = 'A' | 'B' | 'C';

export type MetricEvent =
  | { t: string; kind: 'stage-start' | 'stage-end'; stage: string; host: MetricHost }
  | { t: string; kind: 'decision'; unit: string; verdict: 'approve' | 'revise' | 'reject'; round: number; id?: string; stage?: string }
  | { t: string; kind: 'decision-undone'; id: string; undo?: string }
  | { t: string; kind: 'spend'; job: string; usd: number; capped: boolean; unit?: string; stage?: string }
  | { t: string; kind: 'render'; what: 'roughcut' | 'preview' | 'export'; seconds: number };

const HOSTS = new Set(['A', 'B', 'C']);
const VERDICTS = new Set(['approve', 'revise', 'reject']);
const WHATS = new Set(['roughcut', 'preview', 'export']);
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const optStr = (v: unknown): boolean => v === undefined || str(v);

/** True for an object shaped like one of the events. */
export function isMetricEvent(v: unknown): v is MetricEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  if (!str(e.t) || Number.isNaN(Date.parse(e.t))) return false;
  switch (e.kind) {
    case 'stage-start':
    case 'stage-end': return str(e.stage) && HOSTS.has(e.host as string);
    case 'decision': return str(e.unit) && VERDICTS.has(e.verdict as string) && Number.isInteger(e.round) && (e.round as number) >= 1 && optStr(e.id) && optStr(e.stage);
    case 'decision-undone': return str(e.id) && optStr(e.undo);
    case 'spend': return str(e.job) && num(e.usd) && typeof e.capped === 'boolean' && optStr(e.unit) && optStr(e.stage);
    case 'render': return WHATS.has(e.what as string) && num(e.seconds);
    default: return false;
  }
}

/** What makes two events the same fact. Sync uses it so nothing is recorded twice. */
export function eventKey(e: MetricEvent): string {
  switch (e.kind) {
    case 'stage-start':
    case 'stage-end': return `${e.kind}|${e.stage}|${e.t}`;
    case 'decision': return e.id ? `decision|${e.id}` : `decision|${e.unit}|${e.verdict}|${e.round}|${e.t}`;
    case 'decision-undone': return `undone|${e.undo ?? e.id}`;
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

// ---------------------------------------------------------------------------
// Derived events (read-only over the project)
// ---------------------------------------------------------------------------

/**
 * Decision ids that are retracted. A retraction (a decision-undone event: `id` is what the undo
 * reversed, `undo` the undo's own id) stands only while that undo is not itself retracted, so an
 * undo of an undo brings the original back. A retraction with no `undo` id always stands.
 */
export function retractedIds(pairs: { id: string; undo?: string | undefined }[]): Set<string> {
  const byTarget = new Map<string, (string | undefined)[]>();
  for (const p of pairs) byTarget.set(p.id, [...(byTarget.get(p.id) ?? []), p.undo]);
  const retracted = (id: string, seen: Set<string>): boolean =>
    (byTarget.get(id) ?? []).some((u) => u === undefined || (!seen.has(u) && !retracted(u, new Set([...seen, u]))));
  return new Set([...byTarget.keys()].filter((id) => retracted(id, new Set([id]))));
}

const NOTICE_PREFIX = 'Not applied: ';
const ACTIVE = new Set(['in-progress', 'waiting-spend', 'in-review', 'approved']);

const byTime = (a: { t?: string; at?: string; id?: string }, b: { t?: string; at?: string; id?: string }): number =>
  Date.parse((a.at ?? a.t)!) - Date.parse((b.at ?? b.t)!) || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0);

/**
 * Decision events from the folded `decisions[]`: approve, request-changes
 * (a revise) and decline-spend (a reject), each carrying the decision's id and
 * stage, plus a `decision-undone` event for every decision an undo reverses.
 * `round` is informational (the round the decision closed when it was read);
 * `summarize` numbers the rounds again from the live set. Notes, dismissals and
 * spend approvals aren't review rounds. Decisions folding refused (a
 * "Not applied:" notice names them) are left out.
 */
export function decisionEvents(p: AkukoProject): MetricEvent[] {
  const refused = new Set<string>();
  for (const { unit } of listUnits(p)) {
    for (const c of unit.comments) if (c.decision && c.text.startsWith(NOTICE_PREFIX)) refused.add(c.decision);
  }
  const live = p.decisions.filter((d) => !refused.has(d.id)).sort(byTime);
  const undoes = live.filter((d): d is Extract<Decision, { action: 'undo' }> => d.action === 'undo');
  const undone = retractedIds(undoes.map((d) => ({ id: d.undoes, undo: d.id })));
  const sends = new Map<string, number>();
  const out: MetricEvent[] = [];
  for (const d of live) {
    const key = `${d.unit}|${d.stage}`;
    const base = { t: d.at, kind: 'decision' as const, unit: d.unit, id: d.id, stage: d.stage };
    if (d.action === 'approve') out.push({ ...base, verdict: 'approve', round: (sends.get(key) ?? 0) + 1 });
    else if (d.action === 'request-changes') {
      out.push({ ...base, verdict: 'revise', round: (sends.get(key) ?? 0) + 1 });
      if (!undone.has(d.id)) sends.set(key, (sends.get(key) ?? 0) + 1);
    } else if (d.action === 'decline-spend') out.push({ ...base, verdict: 'reject', round: 1 });
  }
  for (const u of undoes) out.push({ t: u.at, kind: 'decision-undone', id: u.undoes, undo: u.id });
  return out;
}

/**
 * Spend events from the ledger: one per settled entry (done, failed, cancelled),
 * at the money it really cost, with the unit it was for. `capped` is true on the
 * entry that brought what has been spent up to the cap. Entries still `submitted`
 * aren't spend yet.
 */
export function spendEvents(p: AkukoProject): MetricEvent[] {
  const cap = p.budget?.cap ?? null;
  const stageOf = new Map(p.pending_spend.map((j) => [j.id, j.stage]));
  let running = 0;
  const out: MetricEvent[] = [];
  p.ledger.forEach((e, i) => {
    if (e.status === 'submitted') return;
    const usd = e.actual ?? 0;
    running += usd;
    const stage = e.job ? stageOf.get(e.job) : undefined;
    out.push({
      t: e.ts,
      kind: 'spend',
      job: e.id ?? `${e.job ?? 'job'}.${e.unit}#${i}`,
      usd,
      capped: cap !== null && cap > 0 && usd > 0 && running >= cap - 1e-9,
      unit: e.unit,
      ...(stage ? { stage } : {}),
    });
  });
  return out;
}

/**
 * Stage events needed to match the project's stage states, given the events
 * already recorded. A stage first seen already approved gets only a `stage-end`
 * (its time is before metrics); a run still open when the stage goes back to
 * locked or not-started is closed.
 */
export function stageEvents(p: AkukoProject, recorded: MetricEvent[], host: MetricHost, now: string): MetricEvent[] {
  const out: MetricEvent[] = [];
  for (const [stage, rec] of Object.entries(p.stages)) {
    let last: string | undefined;
    for (const e of recorded) if ((e.kind === 'stage-start' || e.kind === 'stage-end') && e.stage === stage) last = e.kind;
    if (!ACTIVE.has(rec.state)) {
      if (last === 'stage-start') out.push({ t: now, kind: 'stage-end', stage, host });
      continue;
    }
    if (rec.state === 'approved') {
      if (last === 'stage-end') continue; // already closed
      out.push({ t: now, kind: 'stage-end', stage, host }); // with no start recorded: before metrics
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

// ---------------------------------------------------------------------------
// Aggregates (what the report shows)
// ---------------------------------------------------------------------------

export interface StageTime { stage: string; hours: number; runs: number; open: boolean; /** First seen already finished: no time recorded. */ before_metrics: boolean }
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
 * Summarise events. The length of the finished film is the latest `export`
 * render when there is one, else `finishedSeconds` (`finishedSeconds(project)`).
 * Open stage runs count up to the latest event (`as_of`).
 *
 * Decisions are de-duplicated by id, retracted ones (`decision-undone`) dropped,
 * and review rounds numbered again per unit and stage from what is left: a
 * round is a send-back and the decision after it, so a unit sent back twice
 * and then approved took 3 rounds.
 *
 * Regenerations: provider calls beyond the first for one unit and stage
 * (a retry, or a re-render after a send-back under a new job). Calls with no
 * unit on them each count as their own unit.
 */
export function summarize(events: MetricEvent[], opts: { finishedSeconds?: number | null } = {}): MetricsSummary {
  const sorted = [...events].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const asOfMs = sorted.length ? Date.parse(sorted[sorted.length - 1]!.t) : null;

  const stageMap = new Map<string, StageTime>();
  const starts = new Map<string, number>();
  for (const e of sorted) {
    if (e.kind !== 'stage-start' && e.kind !== 'stage-end') continue;
    const rec = stageMap.get(e.stage) ?? { stage: e.stage, hours: 0, runs: 0, open: false, before_metrics: false };
    stageMap.set(e.stage, rec);
    if (e.kind === 'stage-start') {
      if (!starts.has(e.stage)) { starts.set(e.stage, Date.parse(e.t)); rec.runs++; rec.before_metrics = false; }
    } else if (starts.has(e.stage)) {
      rec.hours += (Date.parse(e.t) - starts.get(e.stage)!) / 3.6e6;
      starts.delete(e.stage);
    } else if (rec.runs === 0) rec.before_metrics = true;
  }
  for (const [stage, from] of starts) {
    const rec = stageMap.get(stage)!;
    rec.hours += ((asOfMs ?? from) - from) / 3.6e6;
    rec.open = true;
  }

  const undone = retractedIds(sorted.filter((e): e is Extract<MetricEvent, { kind: 'decision-undone' }> => e.kind === 'decision-undone'));
  const seenDecisions = new Set<string>();
  const unitMap = new Map<string, UnitRounds>();
  const sends = new Map<string, number>();
  let declined = 0;
  const decisions = sorted.filter((e): e is Extract<MetricEvent, { kind: 'decision' }> => e.kind === 'decision');
  for (const e of decisions) {
    if (e.id) {
      if (seenDecisions.has(e.id) || undone.has(e.id)) continue;
      seenDecisions.add(e.id);
    }
    if (e.verdict === 'reject') { declined++; continue; }
    const u = unitMap.get(e.unit) ?? { unit: e.unit, rounds: 0, revisions: 0, approved: false };
    unitMap.set(e.unit, u);
    const key = `${e.unit}|${e.stage ?? ''}`;
    const round = (sends.get(key) ?? 0) + 1;
    u.rounds = Math.max(u.rounds, round);
    if (e.verdict === 'revise') { u.revisions++; sends.set(key, round); } else u.approved = true;
  }
  const units = [...unitMap.values()].sort((a, b) => a.unit.localeCompare(b.unit));

  const spends = sorted.filter((e): e is Extract<MetricEvent, { kind: 'spend' }> => e.kind === 'spend');
  const total = spends.reduce((s, e) => s + Math.round(e.usd * 1e6), 0) / 1e6;
  const groups = new Set(spends.map((e) => (e.unit ? `${e.unit}|${e.stage ?? ''}` : `job:${e.job}`)));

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

  const seconds = exported ?? opts.finishedSeconds ?? null;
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

/**
 * Seconds of finished film in a project, when no export render says. A shot's own
 * status is its sketch approval (lib/state.md), so it is finished only when its
 * final picture unit is approved: `<shot>_clip` when the shot wants a clip (`wantsClip`),
 * else `<shot>_keyframe`. Removed shots don't count. Null when none is finished.
 */
export function finishedSeconds(p: AkukoProject): number | null {
  const status = new Map(p.assets.map((a) => [a.id, a.status]));
  const total = listUnits(p, { includeRemoved: false })
    .filter((r) => r.kind === 'shot')
    .reduce((s, r) => {
      const id = r.unit.id;
      const final = wantsClip(r.unit as Shot) ? `${id}_clip` : `${id}_keyframe`;
      return status.get(final) === 'approved' ? s + ((r.unit as { duration_s?: number }).duration_s ?? 0) : s;
    }, 0);
  return total > 0 ? total : null;
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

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
    const r = await syncMetrics(dir, AkukoProjectSchema.parse(JSON.parse(readFileSync(file, 'utf8'))), { host: (opt.host ?? 'B') as MetricHost });
    console.log(JSON.stringify({ added: r.added.length, wrote: r.wrote }));
    return 0; // a metrics write never fails the command
  }
  if (cmd === 'record' && dir && kind) {
    const t = opt.t ?? new Date().toISOString();
    const host = (opt.host ?? 'B') as MetricHost;
    const ev: unknown =
      kind === 'stage-start' || kind === 'stage-end' ? { t, kind, stage: opt.stage, host }
      : kind === 'decision' ? { t, kind, unit: opt.unit, verdict: opt.verdict, round: Number(opt.round ?? 1) }
      : kind === 'spend' ? { t, kind, job: opt.job, usd: Number(opt.usd ?? 0), capped: opt.capped === 'true', ...(opt.unit ? { unit: opt.unit } : {}) }
      : kind === 'render' ? { t, kind, what: opt.what, seconds: Number(opt.seconds) }
      : null;
    if (!isMetricEvent(ev)) { console.error('not a valid metrics event; nothing recorded'); return 2; }
    console.log(JSON.stringify({ wrote: await appendMetrics(dir, [ev]) }));
    return 0;
  }
  console.error('usage: metrics.ts sync <projectDir> | record <projectDir> <stage-start|stage-end|decision|spend|render> [--stage ...]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
