/**
 * akuko — the music-video profile's intake and breakdown: the song is the spine.
 *
 *   - intake records the master audio (the clock), the beat grid
 *     (`../audio/beat-grid.ts`) and the timed lyrics, as units a person reviews;
 *   - breakdown makes one scene per song section and cuts each section into
 *     shots on bar starts (1, 2 or 4 bars a shot, never longer than the model
 *     clip limit in `profiles/music-video/profile.json`); every shot gets its
 *     `film` span on the master and the lyric lines it covers.
 *
 * Judgement (how many bars a shot, what each shot shows, who is in it) is the
 * agent's, as a `SongProposal`. Code allocates every id, snaps every cut, and
 * writes nothing approved. Like the film breakdown, it never creates a second
 * set of shots: on a project that has shots it changes nothing.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  AkukoProjectSchema,
  CameraMoveAkukoSchema,
  ShotTypeAkukoSchema,
  type AkukoProject,
  type Asset,
  type AudioLine,
  type BibleEntry,
  type MasterAudio,
  type Scene,
  type Shot,
} from '../schema/akuko-project.ts';
import { checkIntegrity } from '../schema/integrity.ts';
import { BEAT_GRID_ASSET_ID, BEAT_GRID_URI, isLyricLine, serializeBeatGrid, type BeatGrid, type BeatGridSection, type LyricLine } from '../audio/beat-grid.ts';
import { relockLaterStages } from '../decisions/fold.ts';
import { alreadyBrokenDown, ProposalError } from './apply.ts';
import { lintShots, SONG_SHOT_ID, type LintIssue } from './lint.ts';

export { SONG_SHOT_ID };

export const SONG_PROFILE = 'music-video';
export const isSongProject = (p: Pick<AkukoProject, 'project'>): boolean => p.project.profile === SONG_PROFILE;

// ── the profile file ────────────────────────────────────────────────────

export interface SongProfileDefaults {
  aspect_ratio: string;
  shot_seconds: { min: number; max: number };
  shot_id_pattern: string;
  bars_per_shot: { default: BarsPerShot; allowed: BarsPerShot[] };
}

const PROFILE_FILE = fileURLToPath(new URL('../profiles/music-video/profile.json', import.meta.url));

/** The profile's defaults (the clip limit and the bars a shot), read from `profiles/music-video/profile.json`. */
export function songProfile(file: string = PROFILE_FILE): SongProfileDefaults {
  return (JSON.parse(readFileSync(file, 'utf8')) as { defaults: SongProfileDefaults }).defaults;
}

// ── intake ──────────────────────────────────────────────────────────────

export interface SongIntake {
  master: MasterAudio;
  grid: BeatGrid;
  lyrics: LyricLine[];
  /** Where the lyrics file is, relative to the project. */
  lyricsUri: string;
  now?: () => Date;
}

/** The sha256 of the grid file as stored (`serializeBeatGrid`): recorded on the `audio-beat-grid` asset at intake. */
export const beatGridHash = (g: BeatGrid): string => createHash('sha256').update(serializeBeatGrid(g)).digest('hex');
/** The sha256 of a grid file's text as it is on disk. */
export const beatGridTextHash = (text: string): string => createHash('sha256').update(text).digest('hex');

function intakeAsset(id: string, name: string, uri: string, mime: string, tag: string, now: string): Asset {
  return {
    id, stage: 'intake', status: 'pending-review', comments: [], by_stage: { intake: { status: 'pending-review' } },
    kind: 'other', name, file: { uri, mime }, tags: [tag], updated_at: now,
  };
}

/**
 * Record the song on the project: the master as the clock, the lyric lines
 * (`audio.lines[]`, ids `lyric-<n>`, kind `spoken`), and two intake units for
 * review, the lyrics (`script-source`) and the beat grid (`audio-beat-grid`).
 * Sets the profile to music-video. Re-running with the same song changes
 * nothing; a changed grid or lyrics file sends its unit back to review.
 */
export function completeSongIntake(project: AkukoProject, s: SongIntake): AkukoProject {
  if (!isSongProject(project)) throw new ProposalError([`this is a ${project.project.profile} project, not a music video; start one with \`new --profile ${SONG_PROFILE}\``]);
  if (project.shots.length > 0 || project.scenes.length > 0) throw new ProposalError(['this project already has a breakdown; the song can no longer be replaced (start a new project for a different song)']);
  const now = (s.now ?? (() => new Date()))().toISOString();
  const out = structuredClone(project);
  const lines: AudioLine[] = s.lyrics.map((l) => ({ id: l.id, kind: 'spoken', film_in_s: l.in_s, film_out_s: l.out_s, text: l.text }));
  const before = JSON.stringify((out.audio.lines ?? []).filter(isLyricLine));
  const lyricsChanged = before !== JSON.stringify(lines) || out.script.source !== s.lyricsUri;
  out.audio = { ...out.audio, master: s.master, lines: [...(out.audio.lines ?? []).filter((l) => !isLyricLine(l)), ...lines] };
  out.script.source = s.lyricsUri;
  const hash = beatGridHash(s.grid);
  const upsert = (a: Asset, changed: boolean, what: string) => {
    const i = out.assets.findIndex((x) => x.id === a.id);
    if (i < 0) { out.assets.push(a); return; }
    const cur = out.assets[i]!;
    if (!changed && cur.file?.uri === a.file?.uri) return;
    out.assets[i] = {
      ...cur, file: a.file, status: 'pending-review', stage: 'intake', by_stage: { ...cur.by_stage, intake: { status: 'pending-review' } }, updated_at: now,
      comments: [...cur.comments, { ts: now, stage: 'intake', author: 'agent', text: `Revised: the ${what} changed; please review it again.` }],
    };
  };
  upsert(intakeAsset('script-source', 'Lyrics', s.lyricsUri, 'text/plain', 'lyrics', now), lyricsChanged, 'lyrics');
  const gridAsset = intakeAsset(BEAT_GRID_ASSET_ID, 'Beat grid and sections', BEAT_GRID_URI, 'application/json', 'beat-grid', now);
  gridAsset.file = { ...gridAsset.file!, hash };
  upsert(gridAsset, out.assets.find((a) => a.id === BEAT_GRID_ASSET_ID)?.file?.hash !== hash, 'beat grid');
  // Intake sent back to review: every stage that had opened after it locks again (decisions/fold.ts).
  if (out.assets.some((a) => a.stage === 'intake' && a.status !== 'approved') && out.stages.intake.state === 'approved') {
    out.stages.intake = { state: 'in-review' };
    relockLaterStages(out, 'intake');
  }
  if (out.stages.intake.state === 'in-progress' || out.stages.intake.state === 'not-started') out.stages.intake = { state: 'in-review' };
  out.current_stage = 'intake';
  out.project.updated_at = now;
  const valid = AkukoProjectSchema.parse(out);
  const integrity = checkIntegrity(valid);
  if (integrity.length > 0) throw new ProposalError(integrity.map((i) => `${i.path}: ${i.message}`));
  return valid;
}

/**
 * Is the stored grid the one a person reviewed at intake? `text` is the file
 * as it is on disk. Undefined when it is; otherwise why not.
 */
export function gridFileProblem(p: AkukoProject, text: string): string | undefined {
  const recorded = p.assets.find((a) => a.id === BEAT_GRID_ASSET_ID)?.file?.hash;
  if (recorded === undefined) return `the project records no beat grid; run intake --route song first`;
  if (beatGridTextHash(text) !== recorded) return `${BEAT_GRID_URI} changed since intake recorded it (a hand edit?); run intake --route song again so the new grid is reviewed, then break it down`;
  return undefined;
}

// ── cutting the song into shots ─────────────────────────────────────────

export const SHOT_KINDS = ['performance', 'narrative', 'texture', 'lyric-card', 'visualizer'] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];
const BarsPerShotSchema = z.union([z.literal(1), z.literal(2), z.literal(4)]);
export type BarsPerShot = z.infer<typeof BarsPerShotSchema>;

export interface PlannedShot {
  id: string;
  section: number;
  /** First and last bar the shot covers (bar 0 is the pickup before the first bar). */
  bars: [number, number];
  in_s: number;
  out_s: number;
  /** True when one bar was longer than the clip limit and was cut on its beats (or evenly). */
  split?: boolean;
}

export interface PlannedSection { n: number; label: string; start_s: number; end_s: number; shots: PlannedShot[] }

const EPS = 1e-6;

/**
 * Where every cut goes. Section starts are snapped to the nearest bar start
 * (or 0); each section is cut into groups of `barsPerShot` bars; a group longer
 * than `maxS` is halved until it fits; a single bar longer than `maxS` is cut
 * on its beats (evenly when the grid has none). A pickup before the first bar
 * joins the first bar, and a tail after the last bar start that is shorter
 * than most of a bar joins the last bar. Pure and deterministic: the same
 * grid gives the same cuts.
 */
/**
 * The sections as the cut uses them: each start moved to the nearest bar start
 * (the first at 0), each running to the next, the last to the end of the
 * master. Lyric lines are clamped to these at intake, so none crosses a scene.
 */
export function snappedSections(grid: BeatGrid, durationS: number): BeatGridSection[] {
  const marks = [0, ...grid.downbeats_s.filter((t) => t > EPS && t < durationS - EPS)];
  const snap = (t: number): number => marks.reduce((best, m) => (Math.abs(m - t) < Math.abs(best - t) ? m : best), 0);
  const starts = grid.sections.map((s, i) => (i === 0 ? 0 : snap(s.start_s)));
  return grid.sections.map((s, i) => ({ label: s.label, start_s: starts[i]!, end_s: starts[i + 1] ?? durationS }));
}

export function planSong(grid: BeatGrid, durationS: number, o: { maxS: number; barsPerShot?: (section: number) => BarsPerShot }): PlannedSection[] {
  const downs = grid.downbeats_s.filter((t) => t > EPS && t < durationS - EPS);
  const firstBar = grid.downbeats_s[0]!;
  // Bar starts with their numbers; the pickup (before the first bar) is bar 0.
  const starts: { t: number; bar: number }[] = [{ t: 0, bar: firstBar <= EPS ? 1 : 0 }];
  for (const t of downs) starts.push({ t, bar: grid.downbeats_s.indexOf(t) + 1 });
  const gaps = grid.downbeats_s.slice(1).map((t, k) => t - grid.downbeats_s[k]!).sort((a, b) => a - b);
  const typicalBar = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)]! : (60 / grid.bpm) * 4;
  const sections = snappedSections(grid, durationS).map((s, i) => ({ n: i + 1, ...s }));
  const out: PlannedSection[] = [];
  sections.forEach((s, i) => {
    const end = s.end_s;
    if (end - s.start_s <= EPS) throw new ProposalError([`section ${s.n} (${s.label}) is shorter than a bar once snapped to the bars; merge it with a neighbour in the song map`]);
    const bars = starts.filter((b) => b.t >= s.start_s - EPS && b.t < end - EPS).map((b, k, all) => ({ bar: b.bar, in_s: b.t, out_s: all[k + 1]?.t ?? end }));
    // A pickup shorter than the clip limit joins the first bar.
    if (bars.length > 1 && bars[0]!.bar === 0 && bars[1]!.out_s - bars[0]!.in_s <= o.maxS + EPS) {
      bars.splice(0, 2, { bar: bars[1]!.bar, in_s: 0, out_s: bars[1]!.out_s });
    }
    // A tail after the last bar start, shorter than most of a bar, joins the last bar.
    const lastBar = bars[bars.length - 1]!;
    if (i === sections.length - 1 && bars.length > 1 && lastBar.out_s - lastBar.in_s < 0.75 * typicalBar && lastBar.out_s - bars[bars.length - 2]!.in_s <= o.maxS + EPS) {
      bars.splice(-2, 2, { ...bars[bars.length - 2]!, out_s: lastBar.out_s });
    }
    const per = o.barsPerShot?.(s.n) ?? 2;
    const shots: PlannedShot[] = [];
    const emit = (group: typeof bars): void => {
      const in_s = group[0]!.in_s;
      const out_s = group[group.length - 1]!.out_s;
      if (out_s - in_s <= o.maxS + EPS) {
        shots.push({ id: `s${s.n}_b${group[0]!.bar}`, section: s.n, bars: [group[0]!.bar, group[group.length - 1]!.bar], in_s, out_s });
        return;
      }
      if (group.length > 1) {
        const half = Math.ceil(group.length / 2);
        emit(group.slice(0, half));
        emit(group.slice(half));
        return;
      }
      // One bar longer than a clip: cut it on its beats, else evenly.
      const bar = group[0]!;
      const inner = (grid.beats_s ?? []).filter((t) => t > bar.in_s + EPS && t < bar.out_s - EPS);
      // As even as the limit allows: each cut at the beat nearest an even split (no sliver pieces), else at the split.
      const cuts = [bar.in_s];
      let from = bar.in_s;
      while (bar.out_s - from > o.maxS + EPS) {
        const left = bar.out_s - from;
        const target = from + left / Math.ceil(left / o.maxS);
        const fit = inner.filter((t) => t > from + EPS && t - from <= o.maxS + EPS && bar.out_s - t > EPS)
          .reduce<number | undefined>((best, t) => (best === undefined || Math.abs(t - target) < Math.abs(best - target) ? t : best), undefined);
        from = fit ?? target;
        cuts.push(from);
      }
      cuts.push(bar.out_s);
      for (let k = 0; k + 1 < cuts.length; k++) {
        shots.push({ id: `s${s.n}_b${bar.bar}${k === 0 ? '' : String.fromCharCode(64 + k)}`, section: s.n, bars: [bar.bar, bar.bar], in_s: cuts[k]!, out_s: cuts[k + 1]!, split: true });
      }
    };
    for (let k = 0; k < bars.length; k += per) emit(bars.slice(k, k + per));
    out.push({ n: s.n, label: s.label, start_s: s.start_s, end_s: end, shots });
  });
  return out;
}

// ── the proposal the agent writes ───────────────────────────────────────

const Entry = z.object({
  name: z.string().min(1),
  role: z.string().optional(),
  description: z.string().optional(),
  notes: z.array(z.string()).default([]),
}).strict();

const Look = {
  kind: z.enum(SHOT_KINDS).optional(),
  action: z.string().min(1).optional(),
  shot_type: ShotTypeAkukoSchema.optional(),
  camera_move: CameraMoveAkukoSchema.optional(),
  characters: z.array(z.string()).optional(),
  location: z.string().optional(),
};

export const SongProposalSchema = z.object({
  sections: z.array(z.object({
    n: z.number().int().positive().describe('Section number, in song order from 1 (`plan` prints them).'),
    bars_per_shot: BarsPerShotSchema.optional(),
    summary: z.string().optional(),
    ...Look,
  }).strict()).default([]),
  shots: z.array(z.object({
    id: z.string().describe('A shot id printed by `plan`.'),
    notes: z.string().optional(),
    prompt: z.string().optional(),
    ...Look,
  }).strict()).default([]),
  checklist: z.object({
    characters: z.array(Entry).default([]),
    locations: z.array(Entry).default([]),
    styles: z.array(Entry).default([]),
  }).strict().default({}),
}).strict();
export type SongProposal = z.infer<typeof SongProposalSchema>;
export type SongProposalInput = z.input<typeof SongProposalSchema>;

/** The cuts a proposal asks for (its bars a shot per section), for `plan` and `apply`. */
export function planFor(project: AkukoProject, grid: BeatGrid, proposal: SongProposal = SongProposalSchema.parse({})): PlannedSection[] {
  const master = project.audio.master;
  if (!master) throw new ProposalError(['the project has no master audio: run the song intake first']);
  const d = songProfile();
  const per = new Map(proposal.sections.map((s) => [s.n, s.bars_per_shot] as const));
  return planSong(grid, master.duration_s, { maxS: d.shot_seconds.max, barsPerShot: (n) => per.get(n) ?? d.bars_per_shot.default });
}

/** The plan in a few lines a person can read. */
export function formatPlan(plan: PlannedSection[]): string {
  const f = (t: number) => t.toFixed(2);
  return plan.map((s) => [
    `s${s.n} ${s.label} ${f(s.start_s)}–${f(s.end_s)} s: ${s.shots.length} shot${s.shots.length === 1 ? '' : 's'}`,
    ...s.shots.map((x) => `  ${x.id.padEnd(10)} ${(x.bars[0] === x.bars[1] ? `bar ${x.bars[0]}` : `bars ${x.bars[0]}–${x.bars[1]}`).padEnd(11)} ${f(x.in_s)}–${f(x.out_s)} s (${f(x.out_s - x.in_s)} s)${x.split ? '  one long bar, cut on its beats' : ''}`),
  ].join('\n')).join('\n');
}

// ── applying it ─────────────────────────────────────────────────────────

export interface SongApplyResult {
  project: AkukoProject;
  skipped: boolean;
  reason?: string;
  created: { scenes: number; shots: number; characters: number; locations: number; styles: number };
  lint: LintIssue[];
}

const key = (s: string) => s.trim().toLowerCase();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
/** The kind a shot gets when the proposal names none: a sung line in frame is a performance, the rest texture. */
const defaultKind = (hasLyric: boolean): ShotKind => (hasLyric ? 'performance' : 'texture');
/** A song shot's kind (kept in `intent`, which has no other use in this profile). */
export const songShotKind = (s: Pick<Shot, 'intent'>): ShotKind | undefined => (SHOT_KINDS as readonly string[]).includes(s.intent ?? '') ? (s.intent as ShotKind) : undefined;

/**
 * Write the song's breakdown. Pure: returns a new project. Skips (changes
 * nothing) when the project already has shots or scenes. Throws
 * `ProposalError` for an unusable proposal, a locked stage, or a project with
 * no song.
 */
export function applySongBreakdown(project: AkukoProject, grid: BeatGrid, input: unknown, opts: { now?: () => Date } = {}): SongApplyResult {
  const none = { scenes: 0, shots: 0, characters: 0, locations: 0, styles: 0 };
  if (alreadyBrokenDown(project)) {
    return { project: structuredClone(project), skipped: true, reason: 'this project already has a breakdown; nothing was created', created: none, lint: lintSong(project, grid) };
  }
  if (project.stages.breakdown.state === 'locked' || project.stages.intake.state !== 'approved') throw new ProposalError(['the breakdown stage is locked: intake must be approved first']);
  const parsed = SongProposalSchema.safeParse(input ?? {});
  if (!parsed.success) throw new ProposalError(parsed.error.issues.map((i) => `${i.path.join('.') || 'proposal'}: ${i.message}`));
  const prop = parsed.data;
  const plan = planFor(project, grid, prop);
  const now = (opts.now ?? (() => new Date()))().toISOString();

  // Check the names and ids the proposal uses before writing anything.
  const problems: string[] = [];
  const chars = new Set(prop.checklist.characters.map((c) => key(c.name)));
  const locs = new Set(prop.checklist.locations.map((c) => key(c.name)));
  const ids = new Set(plan.flatMap((s) => s.shots.map((x) => x.id)));
  const checkNames = (at: string, l: { characters?: string[]; location?: string }) => {
    for (const c of l.characters ?? []) if (!chars.has(key(c))) problems.push(`${at}: character "${c}" is not in the checklist`);
    if (l.location !== undefined && !locs.has(key(l.location))) problems.push(`${at}: location "${l.location}" is not in the checklist`);
  };
  prop.sections.forEach((s, i) => {
    if (!plan.some((x) => x.n === s.n)) problems.push(`sections[${i}]: the song has no section ${s.n}`);
    checkNames(`sections[${i}]`, s);
  });
  prop.shots.forEach((s, i) => {
    if (!ids.has(s.id)) problems.push(`shots[${i}]: no shot ${s.id} in the plan (run plan to list them)`);
    checkNames(`shots[${i}]`, s);
  });
  if (problems.length > 0) throw new ProposalError(problems);

  const out = structuredClone(project);
  const created = { ...none };
  const taken = new Set([...out.bible.characters, ...out.bible.locations, ...out.bible.styles].map((e) => e.id));
  const bibleId = (prefix: string, name: string) => {
    let id = `${prefix}_${slug(name)}`;
    for (let n = 2; taken.has(id); n++) id = `${prefix}_${slug(name)}-${n}`;
    taken.add(id);
    return id;
  };
  const entries = (list: z.infer<typeof Entry>[], prefix: string, into: BibleEntry[], count: 'characters' | 'locations' | 'styles') => {
    const m = new Map<string, string>();
    for (const e of list) {
      const found = into.find((x) => key(x.name) === key(e.name));
      if (found) { m.set(key(e.name), found.id); continue; }
      const content = [e.role ? `${e.role}.` : '', e.description ?? ''].join(' ').trim();
      const entry: BibleEntry = {
        id: bibleId(prefix, e.name), stage: 'breakdown', status: 'pending-review', comments: [],
        by_stage: { breakdown: { status: 'pending-review', ...(content !== '' && { content }) } },
        name: e.name, ...(e.role !== undefined && { role: e.role }), ...(e.description !== undefined && { description: e.description }),
        notes: e.notes, refs: [], updated_at: now,
      };
      into.push(entry);
      created[count]++;
      m.set(key(e.name), entry.id);
    }
    return m;
  };
  const charIds = entries(prop.checklist.characters, 'char', out.bible.characters, 'characters');
  const locIds = entries(prop.checklist.locations, 'loc', out.bible.locations, 'locations');
  const styleIds = [...entries(prop.checklist.styles, 'style', out.bible.styles, 'styles').values()];

  const lyric = (out.audio.lines ?? []).filter(isLyricLine);
  const bySection = new Map(prop.sections.map((s) => [s.n, s]));
  const byShot = new Map(prop.shots.map((s) => [s.id, s]));
  const scenes: Scene[] = [];
  const shots: Shot[] = [];
  for (const sec of plan) {
    const sp = bySection.get(sec.n);
    scenes.push({ id: `s${sec.n}`, heading: sec.label, ...(sp?.summary !== undefined && { summary: sp.summary }) });
    for (const x of sec.shots) {
      const o = byShot.get(x.id);
      // A line belongs to the shot it starts in.
      const covered = lyric.filter((l) => l.film_in_s >= x.in_s - EPS && l.film_in_s < x.out_s - EPS);
      const kind = o?.kind ?? sp?.kind ?? defaultKind(covered.length > 0);
      const bars = x.bars[0] === x.bars[1] ? `bar ${x.bars[0]}` : `bars ${x.bars[0]}–${x.bars[1]}`;
      const words = covered.map((l) => `“${l.text}”`).join(' ');
      const action = o?.action ?? sp?.action ?? `${kind[0]!.toUpperCase()}${kind.slice(1)}, ${sec.label}, ${bars}${words ? `: ${words}` : ''}`;
      const who = o?.characters ?? sp?.characters ?? [];
      const where = o?.location ?? sp?.location;
      const refs = [...who.map((c) => charIds.get(key(c))!), ...(where !== undefined ? [locIds.get(key(where))!] : []), ...styleIds];
      shots.push({
        id: x.id, stage: 'breakdown', status: 'pending-review', comments: [],
        by_stage: { breakdown: { status: 'pending-review', content: action } },
        scene: `s${sec.n}`,
        label: `${sec.label}, ${bars}`,
        shot_type: o?.shot_type ?? sp?.shot_type ?? 'unset',
        camera_move: o?.camera_move ?? sp?.camera_move ?? 'unset',
        action,
        duration_s: x.out_s - x.in_s,
        film: { in_s: x.in_s, out_s: x.out_s },
        refs: [...new Set(refs)],
        intent: kind,
        ...(covered.length > 0 && { lines: covered.map((l) => ({ id: l.id, kind: l.kind })), script_line: covered.map((l) => l.text ?? '').join(' / ') }),
        ...(o?.prompt !== undefined && { prompt: o.prompt }),
        ...((o?.notes !== undefined || x.split) && { notes: [x.split ? 'One bar longer than a clip, cut on its beats.' : '', o?.notes ?? ''].filter(Boolean).join(' ') }),
        blocking: [],
        updated_at: now,
      });
    }
  }
  out.scenes = scenes;
  out.shots = shots;
  created.scenes = scenes.length;
  created.shots = shots.length;
  out.stages.breakdown = { state: 'in-review' };
  out.current_stage = 'breakdown';
  out.project.updated_at = now;
  const valid = AkukoProjectSchema.parse(out);
  const integrity = checkIntegrity(valid);
  if (integrity.length > 0) throw new ProposalError(integrity.map((i) => `${i.path}: ${i.message}`));
  return { project: valid, skipped: false, created, lint: lintSong(valid, grid) };
}

// ── lint ────────────────────────────────────────────────────────────────

/**
 * The shot checks (`lintShots`) plus the song's own: every shot starts on a
 * bar start (or a beat, for a long bar cut in pieces, or 0), lies on the
 * master, and is no longer than the clip limit.
 */
export function lintSong(p: AkukoProject, grid: BeatGrid): LintIssue[] {
  const max = songProfile().shot_seconds.max;
  const issues = lintShots(p, { maxSeconds: max });
  const marks = [0, ...grid.downbeats_s];
  const beats = grid.beats_s ?? [];
  const on = (t: number, xs: number[]) => xs.some((m) => Math.abs(m - t) <= EPS);
  for (const s of p.shots) {
    if (!s.film) { issues.push({ severity: 'error', rule: 'duration-missing', shot: s.id, message: `${s.id} has no place on the master (film time). Re-run the song breakdown on a fresh project.` }); continue; }
    if (s.film.out_s - s.film.in_s > max + EPS && !issues.some((i) => i.shot === s.id && i.rule === 'duration-too-long')) {
      issues.push({ severity: 'error', rule: 'duration-too-long', shot: s.id, message: `${s.id} runs ${(s.film.out_s - s.film.in_s).toFixed(2)} s; a clip is at most ${max} s.` });
    }
    const len = s.film.out_s - s.film.in_s;
    if (len < 60 / grid.bpm - EPS) {
      issues.push({ severity: 'warning', rule: 'duration-short', shot: s.id, message: `${s.id} runs ${len.toFixed(2)} s, less than one beat (${(60 / grid.bpm).toFixed(2)} s): too short to read on screen; merge it with a neighbour.` });
    }
    // A piece of one long bar starts on a beat, or anywhere when the grid has no beats (an even split).
    const piece = /[A-Z]$/.test(s.id);
    if (!on(s.film.in_s, marks) && !(piece && (beats.length === 0 || on(s.film.in_s, beats)))) {
      issues.push({ severity: 'warning', rule: 'off-bar', shot: s.id, message: `${s.id} starts at ${s.film.in_s} s, not on a bar start: the cut will not land on the beat.` });
    }
  }
  return issues;
}
