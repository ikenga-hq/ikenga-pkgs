/**
 * akuko — motion stage (stage 5, clips): planning, readiness, jobs, the retry cap (WP-10).
 *
 * Review unit: one planned **asset** per shot (`<shot>_clip`, kind `clip`,
 * stage `motion`, owner = the shot), the same shape as the key-frame stage
 * (`keyframes/plan.ts`): the shot and its approved key frame are never touched,
 * the provider fills the clip asset in place, and decision folding approves the
 * stage when every clip is approved.
 *
 *   planMotion()       create the planned clip assets (idempotent)
 *   unitReadiness()    ready / blocked / in flight / in review / approved
 *   paidAttempts()     paid tries on one clip, from the ledger, with the money spent
 *   buildMotionJob()   one gate-ready Job (default: the next shot), refusing at the retry cap
 *   beginUnits() / abandonUnits() / repairFileless() / recordClipFilm()
 *   the stage roll-up is `refreshMotionStage()` in `stage.ts`, shared with lip-sync (WP-32)
 *
 * Part scope (WP-32): `{ part: 'P7' }` on planning, status and jobs opens one part once its own key frames and
 * bible entries are approved (`stage.ts#partOpenness`), and touches only that part's live shots.
 *
 * The retry cap lives here and not in `spend/` (frozen): a clip's price is per
 * second, so a retry loop is where money goes quickly. Nothing here calls a
 * provider, writes `approved`, or writes the project.
 */

import { createHash } from 'node:crypto';
import { STAGES, type AkukoProject, type Asset, type Shot } from '../schema/akuko-project.ts';
import type { AkukoProviderConfig } from '../providers/config.ts';
import { loadProviderConfig, priceFor, providerConfig } from '../providers/config.ts';
import type { Job, JobItem } from '../providers/contract.ts';
import { AUDIO_SUFFIX, fitSeconds, type Fit, secondsText } from '../providers/fal-video/index.ts';
import { videoLimitsFor } from '../providers/video-limits.ts';
import { requestedChanges } from '../bible/plan.ts';
import { jobRan } from '../keyframes/plan.ts';
import { removedAt } from '../decisions/fold.ts';
import { MANUAL_PROVIDER_ID } from '../spend/gate.ts';
import { motionPrompt } from './prompts.ts';
import { localTreatmentOf, treatmentOf, wantsClip } from './treatment.ts';
import { CLIP_TAG, MOTION_STAGE, partOpenness, partRefusal, partShotIds, partsOf, refreshMotionStage } from './stage.ts';

export { CLIP_TAG, MOTION_STAGE, refreshMotionStage } from './stage.ts';
/** Paid attempts allowed per shot unless the person asks for more. */
export const DEFAULT_MAX_ATTEMPTS = 3;

export class MotionError extends Error {
  override name = 'MotionError';
}

export const assetIdFor = (shotId: string): string => `${shotId}_clip`;
const keyframeIdFor = (shotId: string): string => `${shotId}_keyframe`;
export const isClip = (a: Asset): boolean => a.stage === MOTION_STAGE && a.tags.includes(CLIP_TAG);
export const clipAssets = (p: AkukoProject): Asset[] => p.assets.filter(isClip);
/** Clips that are still part of the film: a clip of a shot removed from the sheet is kept for the record and left out (WP-27, WP-29). */
export const liveClips = (p: AkukoProject): Asset[] => clipAssets(p).filter((a) => removedAt(p, a) === undefined);

const hasFile = (a: Asset | undefined): boolean => a?.file !== undefined;
const approvedWithFile = (a: Asset | undefined): boolean => a !== undefined && a.status === 'approved' && hasFile(a);
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
const money = (n: number): string => String(Number(n.toFixed(4)));
const hash8 = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 8);

// ─────────────────────────────────────────────────────────────────────────
// Planning
// ─────────────────────────────────────────────────────────────────────────

/** A run scoped to one part of the film (`--part P7`). Absent: the whole project, as before. */
export interface Scope { part?: string }

/**
 * Refuse unless the motion stage is open: every earlier stage, through the key frames, approved.
 * With `{ part }`: refuse unless that part is open (`stage.ts#partOpenness`: the stages before the bible approved,
 * and the part's own key frames and the bible entries they use approved), naming what is missing.
 */
export function assertOpen(p: AkukoProject, scope: Scope = {}): void {
  if (scope.part !== undefined) {
    const o = partOpenness(p, scope.part);
    if (!o.open) throw new MotionError(partRefusal(o, partsOf(p)));
    return;
  }
  for (const { id } of STAGES) {
    if (id === MOTION_STAGE) break;
    if (p.stages[id].state !== 'approved') {
      throw new MotionError(`The motion stage is locked: ${id} is "${p.stages[id].state}". It opens when a person has approved every earlier stage, through the key frames.`);
    }
  }
  if (p.stages.motion.state === 'locked') throw new MotionError('The motion stage is still locked; fold the latest decisions first.');
}

export interface PlanResult { project: AkukoProject; created: string[] }

/**
 * Create the planned clip asset for every shot that wants a paid clip and has none. Safe to run again.
 * A shot wants one when its treatment is `video`, or when it has no tier and no treatment (today's
 * behaviour). `still`, `still-move` and `lipsync` shots get none (`treatment.ts`); a shot removed from the
 * sheet gets none.
 */
export function planMotion(project: AkukoProject, now: string, scope: Scope = {}): PlanResult {
  assertOpen(project, scope);
  const p = structuredClone(project);
  const created: string[] = [];
  const only = inScope(p, scope);
  for (const shot of p.shots) {
    if (removedAt(p, shot) !== undefined || !wantsClip(shot) || !only(shot.id)) continue;
    const id = assetIdFor(shot.id);
    if (p.assets.some((a) => a.id === id)) continue;
    p.assets.push({
      id,
      stage: MOTION_STAGE,
      status: 'pending',
      comments: [],
      kind: 'clip',
      owner: shot.id,
      name: `${shot.id} - clip`,
      tags: [CLIP_TAG],
      updated_at: now,
    });
    created.push(id);
  }
  return { project: refreshMotionStage(p), created };
}

/** A filter on shot ids: every shot without a part scope, else the part's live shots. */
export function inScope(p: AkukoProject, scope: Scope = {}): (shotId: string | undefined) => boolean {
  if (scope.part === undefined) return () => true;
  const ids = partShotIds(partOpenness(p, scope.part));
  return (shotId) => shotId !== undefined && ids.has(shotId);
}

// ─────────────────────────────────────────────────────────────────────────
// Readiness
// ─────────────────────────────────────────────────────────────────────────

export type ReadinessState = 'approved' | 'in-review' | 'in-flight' | 'ready' | 'blocked';
export interface Readiness { state: ReadinessState; waiting: string[] }

const shotOf = (p: AkukoProject, a: Asset): Shot => {
  const s = p.shots.find((x) => x.id === a.owner);
  if (!s) throw new MotionError(`clip "${a.id}" has no shot; plan the clips again.`);
  return s;
};

/**
 * Clips that can be made now: live, and the shot is a video shot (`wantsClip`). A planned clip whose shot was
 * moved to another treatment (or got a tier after the clip was planned) is kept in the project but is idle:
 * it is never a candidate for a paid job and never holds the stage back (WP-27 review).
 */
export const activeClips = (p: AkukoProject): Asset[] => liveClips(p).filter((a) => wantsClip(shotOf(p, a)));
/** A kept clip whose shot is not a video shot: idle. */
export const isIdleClip = (p: AkukoProject, a: Asset): boolean => !wantsClip(shotOf(p, a));

// A host-A reservation not yet sent (`reserved`) is not in flight: the send phase must pick the same unit.
const inFlight = (p: AkukoProject, a: Asset): boolean => p.ledger.some((e) => e.unit === a.id && e.status === 'submitted' && e.reserved !== true);

export function unitReadiness(p: AkukoProject, a: Asset): Readiness {
  if (approvedWithFile(a)) return { state: 'approved', waiting: [] };
  if (hasFile(a) && a.status === 'pending-review') return { state: 'in-review', waiting: [] };
  if (inFlight(p, a)) return { state: 'in-flight', waiting: [] };
  const kf = p.assets.find((x) => x.id === keyframeIdFor(shotOf(p, a).id));
  if (!approvedWithFile(kf)) return { state: 'blocked', waiting: [keyframeIdFor(a.owner ?? '')] };
  return { state: 'ready', waiting: [] };
}

// ─────────────────────────────────────────────────────────────────────────
// The retry cap
// ─────────────────────────────────────────────────────────────────────────

export interface Attempts { count: number; spent: number }

/**
 * Paid attempts on one clip so far, and what they cost, by the ledger's own
 * rules (spend/ledger.ts): a `done` entry cost its `actual`, else its
 * estimate; a `failed` or `cancelled` entry cost its `actual`, else nothing.
 * An entry is an **attempt only if it cost money** (amount above 0). So a call
 * that never reached the provider (no key, a refused frame, a rejected request:
 * settled `failed` with no actual) is not an attempt and no money is said to
 * have gone on it, while a finished take, and a failed call that reports a
 * cost, are. A clip of a batch that fell over (settled done at 0) is not one
 * either. Manual takes are free to akuko and are not counted.
 */
export function paidAttempts(p: AkukoProject, unit: string): Attempts {
  let count = 0;
  let spent = 0;
  for (const e of p.ledger) {
    if (e.unit !== unit || e.provider === MANUAL_PROVIDER_ID) continue;
    let cost: number;
    if (e.status === 'done') cost = e.actual ?? e.estimate ?? 0;
    else if (e.status === 'failed' || e.status === 'cancelled') cost = e.actual ?? 0;
    else continue;
    if (cost > 0) { count++; spent += cost; }
  }
  return { count, spent };
}

/** Throw when `unit` has used up its paid attempts. The message names the count and the money, and says the person can raise it. */
export function assertAttemptsLeft(p: AkukoProject, unit: string, max: number): void {
  const { count, spent } = paidAttempts(p, unit);
  if (count >= max) {
    const cur = p.budget?.currency ?? '';
    throw new MotionError(
      `${unit} has had ${plural(count, 'paid attempt')} and ${money(spent)} ${cur} has gone on it; the limit is ${max} per shot. ` +
      `Stop here and tell the person. If they decide to try again they must say so in their own words; then run step again with --max-attempts ${max + 1}.`,
    );
  }
}

export interface StatusRow {
  shot: string;
  asset: string;
  status: Asset['status'];
  state: ReadinessState;
  waiting: string[];
  attempts: number;
  spent: number;
  /** Set when the clip is kept but its shot is not a video shot: why it is idle. */
  idle?: string;
}

export function motionStatus(p: AkukoProject, scope: Scope = {}): StatusRow[] {
  const only = inScope(p, scope);
  return liveClips(p).filter((a) => only(a.owner)).map((a) => {
    const r = unitReadiness(p, a);
    const t = paidAttempts(p, a.id);
    const sh = shotOf(p, a);
    const idle = wantsClip(sh) ? undefined : localTreatmentOf(sh) ? `made on this machine (${localTreatmentOf(sh)}), no provider spend; never a paid clip` : `kept, not a video shot (treatment ${treatmentOf(sh) ?? 'none'}); never made while the shot is not video`;
    return { ...(idle ? { idle } : {}), shot: a.owner ?? '', asset: a.id, status: a.status, state: r.state, waiting: r.waiting, attempts: t.count, spent: t.spent };
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Jobs
// ─────────────────────────────────────────────────────────────────────────

export interface JobIdParts {
  units: string[];
  provider?: string;
  model?: string;
  /** Seconds per unit: a different length is a different price, so a different job. */
  seconds?: Record<string, number>;
  audio?: boolean;
}

/**
 * Deterministic id: `job_mo_<hash of units + provider + model + seconds + sound>_r<n>`.
 * A person's approval binds to one provider, model, length and sound choice, so
 * changing any of them is a new job with a fresh approval. A regeneration after
 * a send-back is the next `r<n>`.
 */
export function motionJobId(p: AkukoProject, o: JobIdParts): string {
  const secs = [...o.units].sort().map((u) => `${u}=${o.seconds?.[u] ?? ''}`).join('|');
  const base = `job_mo_${hash8([[...o.units].sort().join('|'), o.provider ?? '', o.model ?? '', secs, o.audio ? 'audio' : 'silent'].join('#'))}`;
  let n = 1;
  while (jobRan(p, `${base}_r${n}`)) n++;
  return `${base}_r${n}`;
}

export interface BuildOptions {
  provider: string;
  model?: string;
  /** Clip asset ids to make. Default: the next ready shot, alone. */
  units?: string[];
  /** Make every ready clip of this scene in one job. */
  scene?: string;
  /** Only this part's shots, once the part is open (`--part P7`). */
  part?: string;
  /** Ask for native sound where the model has it. Default off. */
  audio?: boolean;
  /** Paid attempts allowed per shot. Default 3; raise only when the person asked in their own words. */
  maxAttempts?: number;
  /** `cover` (default): a clip at least as long as the shot. `nearest`: the closest length the model makes (cheaper, may be shorter). */
  fit?: Fit;
  config?: AkukoProviderConfig;
}

export interface Skipped { unit: string; reason: string }
export interface BuiltJob {
  job: Job;
  units: string[];
  skipped: Skipped[];
  /** Things the person should hear: a length changed to what the model can make, sound off. */
  notes: string[];
}

interface Limits { allowedSeconds: number[] }
const fmt = (n: number): string => String(Number(n.toFixed(4)));
/** What a video provider can make. Unknown providers (and the manual one) have no limit akuko knows about. */
function limitsFor(provider: string, model: string): Limits | undefined {
  return videoLimitsFor(provider, model);
}

/** Resolve the model, applying the sound choice. Sound is a separate model id in config (its own price). */
function resolveModel(config: AkukoProviderConfig, o: BuildOptions): { model: string | undefined; audio: boolean } {
  const entry = providerConfig(config, o.provider);
  if (o.provider === MANUAL_PROVIDER_ID) return { model: o.model, audio: o.audio === true };
  const base = o.model ?? entry.default_model;
  if (base in (entry.unverified_models ?? {})) {
    throw new MotionError(`${o.provider} model "${base}" is listed as price unverified (the provider publishes no per-unit price akuko could check), so it cannot be priced or run. Pick a priced model; doctor lists them.`);
  }
  if (!(base in entry.models)) throw new MotionError(`model "${base}" is not configured for ${o.provider}.`);
  if (o.audio && !base.endsWith(AUDIO_SUFFIX)) {
    const loud = `${base}${AUDIO_SUFFIX}`;
    if (!(loud in entry.models)) throw new MotionError(`${base} has no sound option in config, so sound cannot be asked for with it. Clips are silent; sound is made in the sound stage.`);
    return { model: loud, audio: true };
  }
  return { model: base, audio: base.endsWith(AUDIO_SUFFIX) };
}

/**
 * Build one job. It never submits anything: hand the result to `gate.run()`.
 * By default one shot, the next that is ready, so each approval binds to the
 * amount for that one clip. A shot with no approved key frame is blocked. A
 * shot at the retry cap is refused (or skipped, in a batch).
 */
export function buildMotionJob(p: AkukoProject, o: BuildOptions): BuiltJob {
  const scope: Scope = o.part !== undefined ? { part: o.part } : {};
  assertOpen(p, scope);
  const config = o.config ?? loadProviderConfig();
  const max = o.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(max) || max < 1) throw new MotionError('--max-attempts must be a whole number of 1 or more.');
  const only = inScope(p, scope);
  const all = activeClips(p).filter((a) => only(a.owner));
  const byId = new Map(liveClips(p).map((a) => [a.id, a]));

  let candidates: Asset[];
  if (o.units) {
    candidates = o.units.map((id) => {
      const a = byId.get(id);
      if (!a) throw new MotionError(`"${id}" is not a planned clip; run plan first.`);
      if (!only(a.owner)) throw new MotionError(`${id} is not in part ${o.part}; a run scoped to ${o.part} makes only that part's clips. Nothing was priced.`);
      const sh = shotOf(p, a);
      if (!wantsClip(sh)) throw new MotionError(`${sh.id}: the shot is \`${treatmentOf(sh) ?? 'none'}\`; treat it \`video\` first (only on the person's words), then plan. Nothing was priced.`);
      const r = unitReadiness(p, a);
      if (r.state !== 'ready') throw new MotionError(`${id} cannot be made now (${r.state}${r.waiting.length ? `; its key frame is not approved: ${r.waiting.join(', ')}` : ''}).`);
      return a;
    });
  } else {
    candidates = all.filter((a) => unitReadiness(p, a).state === 'ready' && (o.scene === undefined || shotOf(p, a).scene === o.scene));
  }
  if (candidates.length === 0) {
    const stuck = motionStatus(p, scope).filter((r) => r.state === 'blocked' && !r.idle).map((r) => `${r.asset} (waiting for the approved key frame ${r.waiting.join(', ')})`);
    throw new MotionError(stuck.length ? `Nothing can be made yet: ${stuck.join('; ')}.` : 'Nothing is waiting to be made.');
  }
  if (new Set(candidates.map((a) => a.id)).size !== candidates.length) throw new MotionError('a unit was listed twice');

  const { model, audio } = resolveModel(config, o);
  const limits = limitsFor(o.provider, model ?? '');
  if (o.provider !== MANUAL_PROVIDER_ID && model !== undefined && !limits) {
    throw new MotionError(`akuko has no request rules for ${o.provider} model "${model}".`);
  }

  const notes: string[] = [];
  const seconds: Record<string, number> = {};
  const wanted: Record<string, number> = {};
  const buildItem = (a: Asset): JobItem => {
    assertAttemptsLeft(p, a.id, max);
    const shot = shotOf(p, a);
    const want = shot.duration_s;
    if (want === undefined || !(want > 0)) {
      throw new MotionError(`shot ${shot.id} has no duration; set one on the shot (motion does not guess a length).`);
    }
    let used = want;
    if (limits) {
      const s = fitSeconds(want, limits.allowedSeconds, o.fit ?? 'cover');
      used = s.seconds;
      if (s.changed) {
        const lens = secondsText(limits.allowedSeconds);
        notes.push(
          used > want
            ? `${a.id}: the shot runs ${fmt(want)} s but ${o.provider} makes ${lens} s clips, so this clip is ${used} s (${fmt(used - want)} s longer than the shot, billed; trim it in the editor, or pass --fit nearest to save money with a shorter clip).`
            : `${a.id}: the shot runs ${fmt(want)} s but ${o.provider} makes ${lens} s clips, so this clip is ${used} s${s.capped ? ' (the longest it makes)' : ''}, ${fmt(want - used)} s SHORTER than the shot. It cannot be stretched in the editor; the shot will need another clip or a cutaway.`,
        );
      }
    }
    seconds[a.id] = used;
    wanted[a.id] = want;
    const kf = p.assets.find((x) => x.id === keyframeIdFor(shot.id)) as Asset;
    const asked = (a.status === 'needs-rework' || a.status === 'draft') ? requestedChanges(a) : '';
    return {
      unit: a.id,
      prompt: motionPrompt({ shot, seconds: used, audio }, asked),
      output: 'clip',
      aspect_ratio: p.project.aspect_ratio,
      duration_s: used,
      count: 1,
      ...(shot.negative?.trim() ? { negative: shot.negative } : {}),
      ...(shot.seed !== undefined ? { seed: shot.seed } : {}),
      refs: [{ id: kf.id, uri: kf.file!.uri, role: 'start-frame', note: 'the approved key frame: the first frame of the clip' }],
    };
  };

  // Explicit units: the person named them, so an unbuildable one is an error. Otherwise a clip that
  // cannot be built is skipped and reported and the next ready one is tried.
  const items: JobItem[] = [];
  const skipped: Skipped[] = [];
  for (const a of candidates) {
    if (o.units) { items.push(buildItem(a)); continue; }
    try {
      items.push(buildItem(a));
    } catch (e) {
      skipped.push({ unit: a.id, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (o.scene === undefined) break; // default: one shot
  }
  if (items.length === 0) throw new MotionError(`No ready clip could be made: ${skipped.map((x) => `${x.unit}: ${x.reason}`).join(' ')}`);
  const built = new Set(items.map((i) => i.unit));
  const chosen = candidates.filter((a) => built.has(a.id));
  const units = chosen.map((a) => a.id);
  // Only notes for the clips that were built.
  const keptNotes = notes.filter((n) => units.some((u) => n.startsWith(`${u}:`)));
  if (!audio) keptNotes.push('Sound is off: the clip is silent. Sound is made in the sound stage; say if you want the model to make it (it costs more).');

  const unitSeconds = Object.fromEntries(units.map((u) => [u, seconds[u] as number]));
  const job: Job = {
    id: motionJobId(p, { units, provider: o.provider, model: model ?? '', seconds: unitSeconds, audio }),
    stage: MOTION_STAGE,
    kind: 'video',
    provider: o.provider,
    ...(model !== undefined ? { model } : {}),
    label: labelFor(config, o.provider, model, chosen, unitSeconds, wanted),
    items,
  };
  return { job, units, skipped, notes: keptNotes };
}

/** The job label the spend line shows: the per-second arithmetic for each clip. */
function labelFor(config: AkukoProviderConfig, provider: string, model: string | undefined, chosen: Asset[], seconds: Record<string, number>, wanted: Record<string, number>): string {
  const shots = chosen.map((a) => a.owner).join(', ');
  const head = `Clips: ${plural(chosen.length, 'shot')} (${shots})`;
  if (provider === MANUAL_PROVIDER_ID) return head;
  const price = priceFor(config, provider, model);
  if (price.per !== 'second') return head;
  const parts = chosen.map((a) => {
    const used = seconds[a.id] as number;
    const want = wanted[a.id] as number;
    const extra = used > want ? ` (${money(used)} s billed for a ${money(want)} s shot)` : '';
    return `${a.owner} ${money(used)} s x ${money(price.amount)} ${price.currency}/s = ${money(used * price.amount)}${extra}`;
  });
  return `${head}: ${parts.join('; ')}`;
}

// ─────────────────────────────────────────────────────────────────────────
// Status moves an action may make
// ─────────────────────────────────────────────────────────────────────────

/**
 * Before a run: `pending → draft`. A clip a person sent back (`needs-rework`)
 * becomes `draft` with its old file cleared so the new take fills the same
 * asset; the old file stays where it was stored and the "Revised:" comment
 * says where.
 */
export function beginUnits(project: AkukoProject, ids: string[], ts: string): AkukoProject {
  const p = structuredClone(project);
  for (const id of ids) {
    const a = p.assets.find((x) => x.id === id);
    if (!a) throw new MotionError(`unknown asset "${id}"`);
    if (a.status === 'pending') {
      a.status = 'draft';
    } else if (a.status === 'needs-rework') {
      const prev = a.file?.uri;
      delete a.file;
      a.status = 'draft';
      a.comments.push({ ts, stage: MOTION_STAGE, author: 'agent', text: `Revised: regenerating after the requested changes${prev ? `; the previous take stays at ${prev}` : ''}` });
    } else {
      continue;
    }
    a.by_stage = { ...(a.by_stage ?? {}), [MOTION_STAGE]: { status: 'draft' } };
    a.updated_at = ts;
  }
  return p;
}

/** A run was not accepted: put units `beginUnits` just moved back exactly as they were. */
export function abandonUnits(current: AkukoProject, before: AkukoProject, ids: string[]): AkukoProject {
  const p = structuredClone(current);
  for (const id of ids) {
    const i = p.assets.findIndex((x) => x.id === id);
    const old = before.assets.find((x) => x.id === id);
    const now = p.assets[i];
    if (i >= 0 && old && now && now.status === 'draft' && !hasFile(now)) p.assets[i] = structuredClone(old);
  }
  return p;
}

/**
 * A clip that is `approved` or `pending-review` must have a file. If one has
 * none (an undo restored a status after a revision cleared the file), set it
 * back to `pending`. Allowed only because no clip exists. Never writes `approved`.
 */
export function repairFileless(project: AkukoProject, ts: string): { project: AkukoProject; repaired: string[] } {
  const p = structuredClone(project);
  const repaired: string[] = [];
  for (const a of liveClips(p)) {
    if ((a.status === 'approved' || a.status === 'pending-review') && !hasFile(a)) {
      a.status = 'pending';
      a.by_stage = { ...(a.by_stage ?? {}), [MOTION_STAGE]: { status: 'pending' } };
      a.comments.push({ ts, stage: MOTION_STAGE, author: 'agent', text: 'Revised: restored without a clip; needs generating' });
      a.updated_at = ts;
      repaired.push(a.id);
    }
  }
  return { project: p, repaired };
}

/**
 * Record where each clip sits in film time, as a job starts (WP-32): `film` = its shot's slot on the master clock
 * when the clip was made, `in_s` = the shot's start (a clip starts on its key frame) and `out_s` = the end of the
 * slot or of the clip, whichever comes first. The handoff reads this record. A shot with no `film` records nothing.
 */
export function recordClipFilm(project: AkukoProject, seconds: Record<string, number>): AkukoProject {
  const p = structuredClone(project);
  for (const [id, secs] of Object.entries(seconds)) {
    const a = p.assets.find((x) => x.id === id);
    const shot = a?.owner === undefined ? undefined : p.shots.find((s) => s.id === a.owner);
    if (!a || !shot?.film) continue;
    const out = Math.min(shot.film.out_s, shot.film.in_s + secs);
    if (out > shot.film.in_s) a.film = { in_s: shot.film.in_s, out_s: Number(out.toFixed(6)) };
  }
  return p;
}
