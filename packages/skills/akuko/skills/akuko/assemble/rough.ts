/**
 * akuko — `assemble rough`: a free rough cut from what a person approved, with sound.
 *
 * On a real film run the rough cut was made outside akuko with FFmpeg. This makes that recipe a documented, free
 * command. Like `assemble preview`, it is a **by-product, never a review unit**: it writes no unit, no asset, no
 * decision, no ledger entry and nothing in `akuko.json`, and it moves no stage. Picture lock and its review are not
 * built. No provider, no spend gate, no network.
 *
 * Picture, one segment per live shot in film order, each exactly the shot's length:
 *   - the approved clip (`<shot>_clip`) when there is one: a longer clip plays from its start and is cut at the shot's
 *     end; a shorter one holds its last frame for the rest (`tpad=stop_mode=clone`);
 *   - else the approved key frame, held, with a gentle move only where the shot asks for one (`preview.ts#previewMove`,
 *     rendered by the export's own move renderer);
 *   - else black for its length, with the reason.
 *   Scaled and padded to the preview's frame (1280 x 720 for 16:9), 24 fps by default, then joined.
 *
 * Sound:
 *   - each approved voice-over take at its shot's start plus 0.1 s, loudness-normalised to -16 LUFS; with no
 *     approved take, the single `audio.narration` track from the start;
 *   - beds. The project's **approved** `music` and `sfx` assets (person-supplied with `sound add-music` /
 *     `add-sfx`) are laid without flags, where their `placement:` tag says: `shot:<id>` from that shot's start,
 *     trimmed to the shot; `scene:<id>` across the scene's shots in the cut, trimmed to them; `film` from the start
 *     to the end. Any other status, a missing file, an unknown or untimed place is listed "not laid: <id> (<why>)".
 *     Flags the person gives override: `--music` (`--music-offset`) replaces all the project's music for this
 *     render, `--sfx <file>@<shot>` adds to the project's effects, `--no-project-beds` lays none of them. Music is
 *     ducked under the voice by a compressor keyed from the voice bus, effects sit at -24 LUFS, room tone
 *     (`--room-tone`, flag only: no asset field marks room tone) low under everything (about -36 LUFS, looped);
 *   - mixed with `amix` and `alimiter`; the integrated loudness is measured afterwards (`ebur128`).
 *
 * A project with `audio.master` (locked audio that sets the film's timing) is cut on that clock instead: each shot sits at
 * its `film` time, gaps between shots are black, the film is as long as the master, and the master is laid whole and
 * untouched from the first frame. Voice-over takes and the narration track are then not laid (the master covers
 * them), and so are the project's music and effects (as in the export's master plan); beds given by flags can still go
 * on top.
 *
 * The planning here is pure; the ffmpeg calls are thin.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AkukoProject, Asset, Decision, Shot, StillMove } from '../schema/akuko-project.ts';
import { AkukoProjectSchema, DecisionSchema, removedAt } from '../schema/akuko-project.ts';
import { CHAT_VIEW } from '../decisions/conformed.ts';
import { isAgentAuthor } from '../decisions/fold.ts';
import { decideUnit } from '../review/chat.ts';
import { started, whyNot } from '../handoff/plan-shared.ts';
import { framesAvailable, framesFor, type Fps } from '../handoff/timecode.ts';
import { isVo } from '../sound/plan.ts';
import { buildPlan, placementOf, type ExportPlan, type MediaFile } from '../handoff/plan.ts';
import { moveArgs } from '../handoff/render-moves.ts';
import { previewMove, previewSize, segmentArgs } from './preview.ts';

/** Every rough cut says this, so nobody mistakes it for a stage output. */
export const ROUGH_NOTICE =
  'Rough cut only: a by-product, not a review unit and not saved to the project. No unit, asset, decision or ledger entry was made, nothing in akuko.json changed and no stage moved. The rough cut a person reviews, and picture lock, are assemble roughcut and assemble lock.';

/** A voice-over take starts this long after its shot does (the recipe's breath). */
export const VO_DELAY_S = 0.1;
export const VO_LUFS = -16;
export const SFX_LUFS = -24;
export const MUSIC_LUFS = -24;
export const ROOM_TONE_LUFS = -36;
/** The music fades out over the film's last seconds; room tone too. */
const MUSIC_FADE_S = 2;
/** A music bed fades over its last 2 s, or over half of it when it is shorter than 4 s (a cue on a short shot). */
const musicFade = (len: number): number => Math.min(MUSIC_FADE_S, len / 2);
const ROOM_FADE_S = 1.5;
const SFX_FADE_S = 0.15;

export interface RoughClip {
  asset: string;
  uri: string;
  /** The clip's length, when it could be read. */
  seconds?: number;
  /** Frames cut from the end (the clip is longer than the shot). */
  trimFrames: number;
  /** Frames its last frame is held for (the clip is shorter than the shot). */
  holdFrames: number;
}

export interface RoughSegment {
  n: number;
  /** The shot; empty for a card, and for a gap between shots on the master clock. */
  shot: string;
  /** First frame of the segment in the film. */
  at: number;
  frames: number;
  seconds: number;
  /** `card`: a title, part card or credits (master clock only, as the export places them). */
  source: 'clip' | 'keyframe' | 'black' | 'card';
  /** A clip, a lip-sync clip (`lipsync`), or a video card, conformed to the segment. */
  clip?: RoughClip;
  /** The clip is the shot's approved lip-sync (master clock: the export's choice for the shot). */
  lipsync?: boolean;
  keyframe?: { asset: string; uri: string };
  /** A card: its asset, file, and whether it is a still (held) or a video (conformed like a clip). */
  card?: { asset: string; uri: string; still: boolean };
  move?: StillMove;
  moveFrom?: string;
  /** A key frame held for one piece of its shot's slot (around a lip-sync): the move runs across the whole slot. */
  moveSpan?: { at: number; of: number };
  /** Why the segment is black. */
  black?: string;
  /** Anything else worth saying about the shot (a missing clip file, an unused lip-sync). */
  notes: string[];
}

export type RoughAudioRole = 'vo' | 'narration' | 'master' | 'music' | 'room-tone' | 'sfx';

export interface RoughAudio {
  role: RoughAudioRole;
  /** A project file's uri (vo, narration, master, a project music or sfx asset) or the path the person gave (a flag). */
  src: string;
  asset?: string;
  shot?: string;
  /** A bed's origin: the project's own approved asset (`asset` is set), or a flag the person gave. */
  origin?: 'project' | 'flag';
  /** A bed's placement: the whole film, one scene (its first and last shot in the cut) or one shot. */
  placement?: { film: true } | { scene: string; first: string; last: string } | { shot: string };
  /** Where it starts in the film, in seconds. */
  atS: number;
  /** Seconds skipped at the start of the file (the music offset). */
  skipS?: number;
  /** Longest it may run, in seconds (an effect: its shot's length; room tone and the master: the film's). */
  maxS?: number;
  /** Repeat the file to fill (room tone). */
  loop?: boolean;
  /** Loudness target (LUFS); absent = as it is (the master). */
  lufs?: number;
  /** Ducked under the voice bus (music). */
  ducked?: boolean;
  note?: string;
}

export interface RoughPlan {
  /** `shots`: end to end by duration_s. `master`: at film time on audio.master. */
  mode: 'shots' | 'master';
  fps: Fps;
  width: number;
  height: number;
  totalFrames: number;
  seconds: number;
  segments: RoughSegment[];
  audio: RoughAudio[];
  /** Shots and sound that are not in the cut, and why. */
  leftOut: { what: string; why: string }[];
  /** The project's music and sfx assets that are not laid, and why (their status, a missing file, a flag). */
  notLaid: { asset: string; why: string }[];
  /** Worth knowing; the cut is still made. */
  warnings: string[];
  /** Stop a render (the dry run still prints them): a missing master, an effect on a shot that does not exist. */
  problems: string[];
}

export interface RoughOptions {
  fps: Fps;
  /** Does a project file exist? Default: yes. */
  exists?: (uri: string) => boolean;
  /** A project file's length in seconds (clips, voice-over), when it could be read. */
  lengthOf?: (uri: string) => number | undefined;
  /** Is the master audio on disk? Default: yes. */
  masterExists?: boolean;
  /** Replaces every music asset of the project for this render. */
  music?: { file: string; offsetS?: number };
  roomTone?: { file: string };
  /** Added to the project's effects. */
  sfx?: { file: string; shot: string }[];
  /** Lay the project's approved music and sfx assets. Default: yes (`--no-project-beds` sets false). */
  projectBeds?: boolean;
  /** A master-clock project: the export's own plan (`handoff/plan.ts#buildPlan`), which places every shot and card. */
  placement?: ExportPlan;
}

const fmt = (n: number): string => String(Number(n.toFixed(3)));
const secs = (frames: number, fps: Fps): number => (frames * fps.num) / fps.den;
const live = (p: AkukoProject, a: Asset): boolean => removedAt(p, a) === undefined;
const approvedUnit = (p: AkukoProject, id: string, kind: Asset['kind']): Asset | undefined =>
  p.assets.find((a) => a.id === id && a.kind === kind && a.status === 'approved' && a.file !== undefined && live(p, a));

/** The picture for one shot slot. Pure. */
function picture(p: AkukoProject, shot: Shot, frames: number, o: RoughOptions): Omit<RoughSegment, 'n' | 'shot' | 'at' | 'frames' | 'seconds'> {
  const exists = o.exists ?? (() => true);
  const notes: string[] = [];
  const lip = approvedUnit(p, `${shot.id}_lipsync`, 'lipsync');
  if (lip) notes.push(`its approved lip-sync clip (${lip.id}) is not cut in here; the export places it`);
  const clip = approvedUnit(p, `${shot.id}_clip`, 'clip');
  if (clip && !exists(clip.file!.uri)) notes.push(`its approved clip's file (${clip.file!.uri}) was not found`);
  else if (clip) {
    const seconds = o.lengthOf?.(clip.file!.uri);
    const c: RoughClip = { asset: clip.id, uri: clip.file!.uri, trimFrames: 0, holdFrames: 0 };
    if (seconds === undefined) notes.push('the clip\'s length could not be read; its last frame is held if it runs short');
    else {
      c.seconds = seconds;
      const avail = framesAvailable(seconds, o.fps);
      c.trimFrames = Math.max(0, avail - frames);
      c.holdFrames = Math.max(0, frames - avail);
    }
    return { source: 'clip', clip: c, notes };
  }
  const kf = approvedUnit(p, `${shot.id}_keyframe`, 'keyframe');
  if (kf && exists(kf.file!.uri)) {
    const m = previewMove(shot);
    return { source: 'keyframe', keyframe: { asset: kf.id, uri: kf.file!.uri }, ...(m.move ? { move: m.move, moveFrom: m.from! } : {}), notes };
  }
  const black = kf ? `its key frame file (${kf.file!.uri}) was not found` : clip ? 'its clip file is missing and no key frame is approved' : 'no approved clip or key frame yet';
  return { source: 'black', black, notes };
}

interface BedContext {
  master: boolean;
  filmS: number;
  fps: Fps;
  segments: RoughSegment[];
  byShot: Map<string, RoughSegment>;
  exists: (uri: string) => boolean;
  voiced: boolean;
  notLaid: RoughPlan['notLaid'];
}

/**
 * The project's own music and sfx assets (stage sound, person-supplied), placed where their `placement:` tag says.
 * Only `approved` ones with a file on disk are laid; every other live one goes to `notLaid` with the reason. Pure.
 */
function projectBeds(p: AkukoProject, o: RoughOptions, c: BedContext): RoughAudio[] {
  const out: RoughAudio[] = [];
  const { fps } = c;
  for (const a of p.assets) {
    if (a.stage !== 'sound' || (a.kind !== 'music' && a.kind !== 'sfx') || !live(p, a)) continue;
    const no = (why: string): void => { c.notLaid.push({ asset: a.id, why }); };
    if (a.status !== 'approved') { no(a.status); continue; }
    if (o.projectBeds === false) { no('approved; --no-project-beds'); continue; }
    if (c.master) { no('approved; covered by the master audio, which is laid whole'); continue; }
    if (a.kind === 'music' && o.music) { no('approved; replaced by --music for this render'); continue; }
    if (!a.file) { no('approved, but it has no file'); continue; }
    if (!c.exists(a.file.uri)) { no(`approved, but its file is missing (${a.file.uri})`); continue; }
    const where = placementOf(a);
    let atS: number;
    let maxS: number;
    let placement: NonNullable<RoughAudio['placement']>;
    let shot: string | undefined;
    if (!where) { no('approved, but it records no placement (placement:film|scene:<id>|shot:<id>)'); continue; }
    if ('film' in where) {
      atS = 0;
      maxS = c.filmS;
      placement = { film: true };
    } else if ('shot' in where) {
      const seg = c.byShot.get(where.shot);
      if (!seg) {
        no(p.shots.some((s) => s.id === where.shot) ? `approved, but its shot ${where.shot} is not in the cut (no duration, or removed)` : `approved, but its shot ${where.shot} is not in this project`);
        continue;
      }
      atS = secs(seg.at, fps);
      maxS = seg.seconds;
      placement = { shot: where.shot };
      shot = where.shot;
    } else {
      const inScene = c.segments.filter((s) => s.shot && p.shots.find((x) => x.id === s.shot)?.scene === where.scene);
      if (inScene.length === 0) {
        no(p.scenes.some((s) => s.id === where.scene) ? `approved, but its scene ${where.scene} has no shot in the cut` : `approved, but its scene ${where.scene} is not in this project`);
        continue;
      }
      const first = inScene[0]!;
      const last = inScene[inScene.length - 1]!;
      atS = secs(first.at, fps);
      maxS = secs(last.at + last.frames - first.at, fps);
      placement = { scene: where.scene, first: first.shot, last: last.shot };
    }
    out.push(a.kind === 'music'
      ? { role: 'music', src: a.file.uri, asset: a.id, origin: 'project', placement, ...(shot ? { shot } : {}), atS, maxS, lufs: MUSIC_LUFS, ducked: c.voiced }
      : { role: 'sfx', src: a.file.uri, asset: a.id, origin: 'project', placement, ...(shot ? { shot } : {}), atS, maxS, lufs: SFX_LUFS });
  }
  return out;
}

/** Export warnings about a file's length against its slot: the rough cut holds a short clip's last frame instead, and says so per segment. */
const SLOT_LENGTH_WARNING = /its slot is .* frames?\); the last|could not be read, so it was not checked against its slot/;

/**
 * The master-clock picture, from the export's own plan: one segment per event on its picture track, at the same
 * frame and for the same length. Content follows the rough cut's rules: a clip (or a video card) shorter than its
 * slot holds its last frame where the export leaves a gap; a key frame takes the preview's gentle move; an approved
 * lip-sync is cut in where the export places it, with the key frame held around it. Pure.
 */
function fromExport(p: AkukoProject, pl: ExportPlan, o: RoughOptions): RoughSegment[] {
  const { fps } = o;
  const rate = fps.den / fps.num;
  const exists = o.exists ?? (() => true);
  const shots = new Map(p.shots.map((s) => [s.id, s]));
  const rows = new Map(pl.shots.map((r) => [r.shot, r]));
  const out: RoughSegment[] = [];
  const ev = pl.video;
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i]!;
    let frames = e.frames;
    const next = ev[i + 1];
    if (e.kind === 'clip' && next?.kind === 'gap' && next.shot === e.shot && next.recIn === e.recIn + e.frames && (next.note ?? '').startsWith('rest of the slot')) {
      frames += next.frames;
      i++;
    }
    const notes: string[] = [];
    const base = { n: out.length + 1, at: e.recIn, frames, seconds: secs(frames, fps), notes };
    const conform = (m: MediaFile): RoughClip => {
      const c: RoughClip = { asset: m.asset ?? m.uri, uri: m.uri, trimFrames: 0, holdFrames: 0 };
      if (m.durationS === undefined) { notes.push('the file\'s length could not be read; its last frame is held if it runs short'); return c; }
      const avail = Math.max(0, Math.floor(m.durationS * rate + 1e-6));
      c.seconds = m.durationS;
      c.trimFrames = Math.max(0, avail - frames);
      c.holdFrames = Math.max(0, frames - avail);
      return c;
    };
    if (e.card) {
      const still = e.kind === 'still';
      out.push({ ...base, shot: '', source: 'card', card: { asset: e.card, uri: e.media!.uri, still }, ...(still ? {} : { clip: conform(e.media!) }) });
      continue;
    }
    const shot = shots.get(e.shot);
    if (shot) {
      const clip = approvedUnit(p, `${shot.id}_clip`, 'clip');
      if (clip && !exists(clip.file!.uri) && e.kind !== 'clip') notes.push(`its approved clip's file (${clip.file!.uri}) was not found`);
    }
    if (e.kind === 'gap' || !shot || !e.media) {
      out.push({ ...base, shot: e.shot, source: 'black', black: e.note ?? 'nothing here' });
    } else if (e.kind === 'clip') {
      out.push({ ...base, shot: e.shot, source: 'clip', clip: conform(e.media), ...(e.from === 'lipsync' ? { lipsync: true } : {}) });
    } else {
      const m = previewMove(shot);
      const row = rows.get(shot.id);
      const piece = row?.uses === 'lipsync' && (e.recIn !== row.recIn || e.frames !== row.frames) ? { at: e.recIn - row.recIn, of: row.frames } : undefined;
      out.push({
        ...base, shot: e.shot, source: 'keyframe', keyframe: { asset: e.media.asset ?? e.media.uri, uri: e.media.uri },
        ...(m.move ? { move: m.move, moveFrom: m.from!, ...(piece ? { moveSpan: piece } : {}) } : {}),
      });
    }
  }
  return out;
}

/**
 * The rough cut's plan, with a master-clock project placed by the export's own plan (`handoff/plan.ts#buildPlan`,
 * the same placement the FCPXML is written from). A project without a master is planned end to end, as before.
 */
export async function planRoughCut(p: AkukoProject, o: RoughOptions): Promise<RoughPlan> {
  if (!p.audio.master) return planRough(p, o);
  const exists = o.exists ?? (() => true);
  const placement = await buildPlan({
    project: p,
    fps: o.fps,
    exists,
    probe: async (uri) => { const d = o.lengthOf?.(uri); return d === undefined ? {} : { durationS: d }; },
    // The master's presence is the rough cut's own check (`masterExists`, a "cannot render" line), not the export's.
    resolveMaster: async () => ({ exists: true }),
  });
  placement.warnings = placement.warnings.filter((w) => !SLOT_LENGTH_WARNING.test(w));
  return planRough(p, { ...o, placement });
}

/** The rough cut: picture segments and audio placements. Pure; reads the project only (and, on the master clock, the export's plan). */
export function planRough(p: AkukoProject, o: RoughOptions): RoughPlan {
  const { fps } = o;
  const { width, height } = previewSize(p);
  const exists = o.exists ?? (() => true);
  const segments: RoughSegment[] = [];
  const leftOut: RoughPlan['leftOut'] = [];
  const warnings: string[] = [];
  const problems: string[] = [];
  const master = p.audio.master;
  const mode: RoughPlan['mode'] = master ? 'master' : 'shots';
  if (master && o.placement && o.placement.master === undefined) throw new Error('The placement given is not a master-clock plan, but the project has audio.master.');
  let totalFrames = 0;

  if (!master) {
    let at = 0;
    for (const s of p.shots) {
      if (removedAt(p, s) !== undefined) continue;
      if (!(s.duration_s !== undefined && s.duration_s > 0)) {
        leftOut.push({ what: `shot ${s.id}`, why: 'it has no duration, so it cannot be timed' });
        continue;
      }
      const frames = framesFor(s.duration_s, fps);
      segments.push({ n: segments.length + 1, shot: s.id, at, frames, seconds: secs(frames, fps), ...picture(p, s, frames, o) });
      at += frames;
    }
    totalFrames = at;
  } else {
    // On the master clock the export's own plan places every shot and card (handoff/master.ts): one segment per event
    // on its picture track, at the same frame, so the rough cut and the FCPXML agree frame for frame (parity.test.ts).
    const pl = o.placement;
    if (!pl) throw new Error('A project on the master clock is placed by the export\'s own plan: use planRoughCut, which builds it.');
    totalFrames = pl.totalFrames;
    segments.push(...fromExport(p, pl, o));
    for (const l of pl.leftOut) leftOut.push({ what: `${l.what} ${l.unit}`, why: l.why });
    warnings.push(...pl.warnings);
  }

  const filmS = secs(totalFrames, fps);
  const byShot = new Map<string, RoughSegment>();
  for (const s of segments) if (s.shot && !byShot.has(s.shot)) byShot.set(s.shot, s);
  const audio: RoughAudio[] = [];

  // ── voice ─────────────────────────────────────────────────────────────
  const takes = p.assets.filter((a) => isVo(a) && a.owner !== undefined && live(p, a));
  if (master) {
    if (o.masterExists === false) problems.push(`The master audio is missing: ${master.uri}. A project with audio.master is cut on its clock and needs the file.`);
    audio.push({ role: 'master', src: master.uri, atS: 0, maxS: filmS, note: 'the locked master, laid whole and untouched from the first frame' });
    const covered = takes.filter((a) => started(a)).length + (p.audio.narration?.audio?.uri ? 1 : 0);
    if (covered > 0) warnings.push(`${covered} voice-over file(s) are covered by the master and not laid.`);
  } else {
    for (const a of takes) {
      const seg = byShot.get(a.owner!);
      if (a.status !== 'approved' || !a.file || !exists(a.file.uri)) {
        if (started(a)) leftOut.push({ what: `voice-over ${a.id}`, why: whyNot(a, exists) });
        continue;
      }
      if (!seg) { leftOut.push({ what: `voice-over ${a.id}`, why: `its shot ${a.owner} is not in the cut (no duration, or removed)` }); continue; }
      const atS = secs(seg.at, fps) + VO_DELAY_S;
      const len = o.lengthOf?.(a.file.uri);
      const over = len !== undefined ? atS + len - secs(seg.at + seg.frames, fps) : 0;
      if (over > 1e-3) warnings.push(`${a.id}: the take (${fmt(len!)} s) starting ${VO_DELAY_S} s into its shot runs ${fmt(over)} s past the end of ${seg.shot}; it is kept whole.`);
      audio.push({ role: 'vo', src: a.file.uri, asset: a.id, shot: seg.shot, atS, lufs: VO_LUFS });
    }
    const narr = p.audio.narration?.audio?.uri;
    if (!audio.some((x) => x.role === 'vo') && narr) {
      if (exists(narr)) audio.push({ role: 'narration', src: narr, atS: 0, maxS: filmS, lufs: VO_LUFS, note: 'the single narration track sound sync built (no approved take was found on its own)' });
      else leftOut.push({ what: 'narration track', why: `its file is missing (${narr})` });
    }
  }
  const voiced = audio.length > 0;

  // ── beds: the project's approved music and effects, and the flags ──────
  const notLaid: RoughPlan['notLaid'] = [];
  const project = projectBeds(p, o, { master: master !== undefined, filmS, fps, segments, byShot, exists, voiced, notLaid });
  if (o.music) {
    const skip = o.music.offsetS ?? 0;
    audio.push({ role: 'music', src: o.music.file, origin: 'flag', placement: { film: true }, atS: 0, ...(skip > 0 ? { skipS: skip } : {}), maxS: filmS, lufs: MUSIC_LUFS, ducked: voiced });
  }
  audio.push(...project.filter((a) => a.role === 'music'));
  if (o.roomTone) audio.push({ role: 'room-tone', src: o.roomTone.file, origin: 'flag', atS: 0, maxS: filmS, loop: true, lufs: ROOM_TONE_LUFS });
  for (const fx of o.sfx ?? []) {
    const seg = byShot.get(fx.shot);
    if (seg) { audio.push({ role: 'sfx', src: fx.file, origin: 'flag', placement: { shot: fx.shot }, shot: fx.shot, atS: secs(seg.at, fps), maxS: seg.seconds, lufs: SFX_LUFS }); continue; }
    const s = p.shots.find((x) => x.id === fx.shot);
    if (s) leftOut.push({ what: `effect ${fx.file}`, why: `its shot ${fx.shot} is not in the cut (no duration or film time, or removed)` });
    else problems.push(`--sfx ${fx.file}@${fx.shot}: there is no shot ${fx.shot} in this project.`);
  }
  audio.push(...project.filter((a) => a.role === 'sfx'));

  // Two music beds at the same time are both laid (a film bed under a scene's cue, say); say so, the person listens.
  const music = audio.filter((a) => a.role === 'music');
  for (let i = 0; i < music.length; i++) {
    for (let j = i + 1; j < music.length; j++) {
      const [a, b] = [music[i]!, music[j]!];
      const from = Math.max(a.atS, b.atS);
      const to = Math.min(a.atS + (a.maxS ?? filmS), b.atS + (b.maxS ?? filmS));
      if (to - from > 1e-3) warnings.push(`Music ${a.asset ?? a.src} and ${b.asset ?? b.src} play together from ${fmt(from)} s to ${fmt(to)} s; both are laid (listen for a clash).`);
    }
  }

  return { mode, fps, width, height, totalFrames, seconds: filmS, segments, audio, leftOut, notLaid, warnings, problems };
}

/** A bed's name and where it came from: `film_music_1 (project asset, audio/music/x.wav)` or `m.wav (--music)`. */
const bedName = (a: RoughAudio, flag: string): string => (a.origin === 'project' ? `${a.asset} (project asset, ${a.src})` : `${a.src} (${flag})`);

/** A bed's placement and trim, in words. */
function where(a: RoughAudio): string {
  const span = `from ${fmt(a.atS)} s, trimmed to ${fmt(a.maxS!)} s`;
  const pl = a.placement;
  if (!pl || 'film' in pl) return `film-wide from ${fmt(a.atS)} s to the end (${fmt(a.maxS!)} s)`;
  if ('shot' in pl) return `on shot ${pl.shot} ${span} (the shot)`;
  return `on scene ${pl.scene} ${span} (${pl.first === pl.last ? pl.first : `${pl.first} to ${pl.last}`})`;
}

/** One line per segment and per sound, plus the notice: what the person is told, with or without ffmpeg. */
export function describeRough(plan: RoughPlan, notice: string = ROUGH_NOTICE): string {
  const L: string[] = [];
  const clock = plan.mode === 'master' ? ', on the master clock' : '';
  const nShots = new Set(plan.segments.filter((s) => s.shot && s.source !== 'card').map((s) => s.shot)).size;
  const nCards = plan.segments.filter((s) => s.source === 'card').length;
  L.push(`Rough cut: ${nShots} shot(s)${nCards ? `, ${nCards} card(s)` : ''}, ${fmt(plan.seconds)} s at ${plan.fps.label} fps, ${plan.width} x ${plan.height}${clock}.`);
  L.push('Picture:');
  const sp = (f: number): string => fmt(secs(f, plan.fps));
  const fitOf = (s: RoughSegment): string => {
    const c = s.clip!;
    const len = c.seconds !== undefined ? ` (${fmt(c.seconds)} s)` : ' (length unknown)';
    const fit = c.trimFrames > 0 ? `: plays its first ${fmt(s.seconds)} s, cuts the last ${sp(c.trimFrames)} s (${c.trimFrames} frames)`
      : c.holdFrames > 0 ? `: holds its last frame for ${sp(c.holdFrames)} s (${c.holdFrames} frames)`
      : c.seconds !== undefined ? ': fits' : '';
    return `${len}${fit}`;
  };
  for (const s of plan.segments) {
    let what: string;
    if (s.source === 'clip') {
      what = `${s.lipsync ? 'lip-sync clip' : 'clip'} ${s.clip!.asset}${fitOf(s)}`;
    } else if (s.source === 'keyframe') {
      const piece = s.moveSpan ? ` (frames ${s.moveSpan.at} to ${s.moveSpan.at + s.frames} of its ${s.moveSpan.of}, held around its lip-sync)` : '';
      what = `key frame ${s.keyframe!.asset}${s.move ? `, gentle move from ${s.moveFrom}` : ', held still'}${piece}`;
    } else if (s.source === 'card') {
      what = s.card!.still ? `card ${s.card!.asset} (still), held` : `card ${s.card!.asset} (video)${fitOf(s)}`;
    } else what = `black (${s.black})`;
    const where = plan.mode === 'master' ? `at ${sp(s.at)} s  ` : '';
    L.push(`  ${String(s.n).padStart(3, ' ')}  ${s.shot || (s.source === 'card' ? s.card!.asset : '(gap)')}  ${where}${fmt(s.seconds)} s  ${what}`);
    for (const n of s.notes) L.push(`         note: ${n}`);
  }
  L.push('Sound:');
  if (plan.audio.length === 0) L.push('  none: the cut is silent (no approved voice-over, no beds laid)');
  for (const a of plan.audio) {
    const lufs = a.lufs !== undefined ? `, ${a.lufs} LUFS` : '';
    switch (a.role) {
      case 'vo': L.push(`  voice-over ${a.asset} at ${fmt(a.atS)} s (start of ${a.shot} + ${VO_DELAY_S} s)${lufs}`); break;
      case 'narration': L.push(`  narration track ${a.src} from 0 s${lufs}: ${a.note}`); break;
      case 'master': L.push(`  master ${a.src} from 0 s: ${a.note}`); break;
      case 'music': L.push(`  music ${bedName(a, '--music')} ${where(a)}${a.skipS ? `, starting ${fmt(a.skipS)} s into the file` : ''}${lufs}${a.ducked ? ', ducked under the voice' : ''}, fades out over its last ${fmt(musicFade(a.maxS ?? plan.seconds))} s`); break;
      case 'room-tone': L.push(`  room tone ${a.src} (--room-tone) under everything, looped${lufs}`); break;
      case 'sfx': L.push(`  effect ${bedName(a, '--sfx')} ${where(a)}${lufs}`); break;
    }
  }
  if (plan.audio.length > 0) L.push(plan.audio.length === 1 && plan.audio[0]!.role === 'master' ? '  mix: the master alone, untouched' : '  mix: amix, then alimiter; loudness measured after the render');
  for (const l of plan.leftOut) L.push(`  left out ${l.what}: ${l.why}`);
  for (const n of plan.notLaid) L.push(`  not laid: ${n.asset} (${n.why})`);
  for (const w of plan.warnings) L.push(`  warning: ${w}`);
  for (const p of plan.problems) L.push(`  cannot render: ${p}`);
  L.push(notice);
  return L.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────
// The mix (a filtergraph), pure
// ─────────────────────────────────────────────────────────────────────────

const VOICE_ROLES = new Set<RoughAudioRole>(['vo', 'narration', 'master']);
const TP: Partial<Record<RoughAudioRole, number>> = { vo: -2, narration: -2, music: -4, sfx: -6, 'room-tone': -6 };

/**
 * The audio filtergraph for the plan, with input `firstInput` as the first sound (input 0 is the picture), ending in
 * `[mix]`. Undefined when the cut is silent. The recipe: each voice-over loudness-normalised and delayed to its
 * place; music trimmed by its offset, normalised and ducked by a compressor keyed from the voice bus; room tone
 * low and looped; effects trimmed to their shot; everything mixed, padded or cut to the film's length, limited.
 */
export function audioGraph(plan: RoughPlan, firstInput = 1): string | undefined {
  if (plan.audio.length === 0) return undefined;
  const film = fmt(plan.seconds);
  const lines: string[] = [];
  const voice: string[] = [];
  const sfx: string[] = [];
  const musicL: string[] = [];
  let room: string | undefined;
  plan.audio.forEach((a, k) => {
    const f: string[] = [];
    if (a.skipS) f.push(`atrim=start=${fmt(a.skipS)}`, 'asetpts=N/SR/TB');
    if (a.maxS !== undefined && a.role !== 'music') f.push(`atrim=0:${fmt(a.maxS)}`, 'asetpts=N/SR/TB');
    f.push('aformat=channel_layouts=stereo', 'aresample=48000');
    if (a.lufs !== undefined) f.push(`loudnorm=I=${a.lufs}:TP=${TP[a.role] ?? -2}${a.role === 'vo' || a.role === 'narration' ? ':LRA=7' : ''}`);
    if (a.role === 'sfx') f.push(`afade=t=out:st=${fmt(Math.max(0, a.maxS! - SFX_FADE_S))}:d=${SFX_FADE_S}`);
    if (a.role === 'music') {
      const len = a.maxS ?? plan.seconds;
      const d = musicFade(len);
      f.push(`atrim=0:${fmt(len)}`, `afade=t=out:st=${fmt(Math.max(0, len - d))}:d=${fmt(d)}`);
    }
    if (a.role === 'room-tone') f.push(`afade=t=out:st=${fmt(Math.max(0, plan.seconds - ROOM_FADE_S))}:d=${ROOM_FADE_S}`);
    const ms = Math.round(a.atS * 1000);
    if (ms > 0) f.push(`adelay=delays=${ms}:all=1`);
    const label = `a${k}`;
    lines.push(`[${firstInput + k}]${f.join(',')}[${label}]`);
    if (VOICE_ROLES.has(a.role)) voice.push(label);
    else if (a.role === 'sfx') sfx.push(label);
    else if (a.role === 'music') musicL.push(label);
    else room = label;
  });
  const bus = (labels: string[], name: string): string | undefined => {
    if (labels.length === 0) return undefined;
    if (labels.length === 1) return labels[0];
    lines.push(`${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:normalize=0[${name}]`);
    return name;
  };
  let vo = bus(voice, 'vobus');
  const fx = bus(sfx, 'sfxbus');
  let music = bus(musicL, 'musbus');
  if (music && plan.audio.some((a) => a.role === 'music' && a.ducked) && vo) {
    lines.push(`[${vo}]asplit=2[vo1][vosc]`);
    // sidechaincompress ends when either input ends: pad the key to the film, or the music stops after the last line.
    lines.push(`[vosc]apad=whole_dur=${film}[vokey]`);
    lines.push(`[${music}][vokey]sidechaincompress=threshold=0.05:ratio=4:attack=20:release=400[musd]`);
    vo = 'vo1';
    music = 'musd';
  }
  const all = [vo, music, room, fx].filter((x): x is string => x !== undefined);
  const masterOnly = plan.audio.length === 1 && plan.audio[0]!.role === 'master';
  const tail = `apad,atrim=0:${film}${masterOnly ? '' : ',alimiter=limit=0.89'}[mix]`;
  if (all.length === 1) lines.push(`[${all[0]}]${tail}`);
  else lines.push(`${all.map((l) => `[${l}]`).join('')}amix=inputs=${all.length}:normalize=0:duration=longest,${tail}`);
  return lines.join(';\n') + '\n';
}

// ─────────────────────────────────────────────────────────────────────────
// ffmpeg: how to pass a filtergraph file
// ─────────────────────────────────────────────────────────────────────────

/** `slash`: `-/filter_complex <file>` (FFmpeg 7 and later). `script`: `-filter_complex_script <file>` (older; deprecated, then gone). */
export type FilterFileStyle = 'slash' | 'script';

export const filterFileArgs = (style: FilterFileStyle, file: string): string[] =>
  style === 'slash' ? ['-/filter_complex', file] : ['-filter_complex_script', file];

/** Which way to try first, from `ffmpeg -version`: a release 7 or later takes `-/filter_complex`, an older one the script option; an unreadable version (a git build) tries the new way first. */
export function filterFileOrder(versionText: string | undefined): [FilterFileStyle, FilterFileStyle] {
  const m = /ffmpeg version n?(\d+)\.(\d+)/i.exec(versionText ?? '');
  if (m && Number(m[1]) < 7) return ['script', 'slash'];
  return ['slash', 'script'];
}

/** Run `build(style)` with the first style; if ffmpeg refuses it, run it again with the other. */
export async function runWithFilterFile<T>(order: [FilterFileStyle, FilterFileStyle], attempt: (style: FilterFileStyle) => Promise<T>): Promise<{ style: FilterFileStyle; result: T }> {
  try {
    return { style: order[0], result: await attempt(order[0]) };
  } catch (first) {
    try {
      return { style: order[1], result: await attempt(order[1]) };
    } catch (second) {
      const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
      throw new Error(`ffmpeg refused the mix both ways. With ${order[0]}: ${msg(first)}\nWith ${order[1]}: ${msg(second)}`);
    }
  }
}

/** The integrated loudness from ffmpeg's `ebur128` summary, or undefined. */
export function parseIntegratedLufs(stderr: string): number | undefined {
  const all = [...stderr.matchAll(/Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
  const last = all.at(-1);
  return last ? Number(last[1]) : undefined;
}

// ─────────────────────────────────────────────────────────────────────────
// Rendering (thin)
// ─────────────────────────────────────────────────────────────────────────

/** Runs ffmpeg; resolves its stderr, rejects with it on a non-zero exit. */
export type RoughRunner = (cmd: string, args: string[]) => Promise<string>;

const spawnRunner: RoughRunner = (cmd, args) =>
  new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => { err += String(c); });
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok(err) : fail(new Error(`${cmd} exited ${code}: ${err.trim().slice(-800)}`))));
  });

const ENCODE = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-an', '-map_metadata', '-1'];
const rate = (fps: Fps): string => `${fps.den}/${fps.num}`;

/**
 * ffmpeg arguments that conform an approved clip to its slot: converted to the cut's frame rate, fitted into the
 * frame, its last frame held for any shortfall (with two spare frames against rounding), cut at exactly the
 * slot's frames. Its own sound is dropped. Pure.
 */
export function clipArgs(plan: Pick<RoughPlan, 'width' | 'height' | 'fps'>, seg: Pick<RoughSegment, 'frames' | 'clip'>, file: string, out: string): string[] {
  const { width: W, height: H, fps } = plan;
  const c = seg.clip!;
  const hold = c.seconds === undefined ? seg.frames : c.holdFrames + 2;
  const vf = [
    `fps=${rate(fps)}`,
    `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`,
    'setsar=1',
    `tpad=stop_mode=clone:stop=${hold}`,
    'format=yuv420p',
  ].join(',');
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', vf, '-frames:v', String(seg.frames), '-r', rate(fps), ...ENCODE, out];
}

export interface RenderRoughOptions {
  out: string;
  /** A project file's path on disk, from its uri (clips, key frames, voice-over, narration, the master). */
  pathOf: (uri: string) => string | undefined;
  ffmpeg?: string;
  /** Default: ffmpeg answers `-version`. */
  available?: boolean;
  /** `ffmpeg -version` output, to choose how the filtergraph file is passed. Default: asked. */
  versionText?: string;
  run?: RoughRunner;
  /**
   * Keep each rendered part here, named by what is in it (its file, length, move, frame size and rate), and reuse a
   * part whose content has not changed: a re-render then renders only the segments that changed, joins the parts
   * and mixes the sound again. Parts no longer in the cut are removed. Absent: a temp folder, nothing kept.
   */
  partsDir?: string;
}

/** Which segments were rendered and how many parts were reused (with `partsDir`). */
export interface PartsReport { rendered: number[]; reused: number }

export type RenderRoughResult =
  | { status: 'written'; out: string; seconds: number; lufs?: number; filterStyle?: FilterFileStyle; parts: PartsReport }
  | { status: 'no-ffmpeg'; message: string };

/** The ffmpeg arguments for one segment's picture. Pure. */
export function partArgs(plan: Pick<RoughPlan, 'width' | 'height' | 'fps'>, seg: RoughSegment, file: string | undefined, out: string): string[] {
  if (seg.source === 'clip' || (seg.source === 'card' && !seg.card!.still)) return clipArgs(plan, seg, file!, out);
  if (seg.source === 'card') return segmentArgs(plan, { frames: seg.frames }, file, out);
  if (seg.source === 'keyframe' && seg.move && seg.moveSpan) {
    return moveArgs({ image: file!, move: seg.move, frames: seg.frames, at: seg.moveSpan.at, of: seg.moveSpan.of, width: plan.width, height: plan.height, fps: plan.fps }, out);
  }
  return segmentArgs(plan, seg, seg.source === 'keyframe' ? file : undefined, out);
}

/** The file a segment's picture is read from (its project uri), if any. */
export const partUri = (seg: RoughSegment): string | undefined => seg.clip?.uri ?? seg.keyframe?.uri ?? seg.card?.uri;

/**
 * A part's cache name: a hash of everything that decides its pixels: the ffmpeg arguments that make it (with the input
 * and output paths left out, so a change to the encoder or the filters makes a new part) and the input file's stamp.
 */
export function partKey(plan: Pick<RoughPlan, 'width' | 'height' | 'fps'>, seg: RoughSegment, file?: { size: number; mtimeMs: number }): string {
  const hasInput = partUri(seg) !== undefined && seg.source !== 'black';
  const what = {
    v: 2, args: partArgs(plan, seg, hasInput ? '<in>' : undefined, '<out>'), uri: partUri(seg) ?? null,
    file: file ? [file.size, Math.round(file.mtimeMs)] : null,
  };
  return createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 24);
}

/** Move `from` to `to`: a rename, or across volumes a copy to `<to>.partial` beside it and then a rename, so `to` is never half written. */
async function moveInto(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch {
    const partial = `${to}.partial`;
    await copyFile(from, partial);
    await rename(partial, to);
    await rm(from, { force: true });
  }
}

/** Render the plan to one MP4. Writes only `out` (and a temp folder it removes). */
export async function renderRough(plan: RoughPlan, o: RenderRoughOptions): Promise<RenderRoughResult> {
  const cmd = o.ffmpeg ?? 'ffmpeg';
  const version = o.available === undefined || o.versionText === undefined ? spawnSync(cmd, ['-version'], { encoding: 'utf8' }) : undefined;
  if (!(o.available ?? version?.status === 0)) {
    return { status: 'no-ffmpeg', message: 'ffmpeg was not found, so no rough cut was made and nothing was written. Install ffmpeg (or run where it is available) and run assemble rough again; the plan above is what it would make.' };
  }
  if (plan.problems.length > 0) throw new Error(`The rough cut cannot be rendered: ${plan.problems.join(' ')}`);
  if (plan.segments.length === 0) throw new Error('There is nothing to cut: no shot has a duration.');
  const run = o.run ?? spawnRunner;
  const need = (uri: string, what: string): string => {
    const p = o.pathOf(uri);
    if (p === undefined || !existsSync(p)) throw new Error(`The ${what} (${uri}) is not on disk.`);
    return p;
  };
  const work = await mkdtemp(join(tmpdir(), 'akuko-rough-'));
  try {
    const parts: string[] = [];
    const report: PartsReport = { rendered: [], reused: 0 };
    if (o.partsDir) await mkdir(o.partsDir, { recursive: true });
    for (const seg of plan.segments) {
      const uri = partUri(seg);
      const what = seg.source === 'card' ? `card ${seg.card!.asset}` : `${seg.source === 'keyframe' ? 'key frame' : seg.lipsync ? 'lip-sync clip' : 'clip'} for ${seg.shot}`;
      const file = uri !== undefined && seg.source !== 'black' ? need(uri, what) : undefined;
      let part: string;
      if (o.partsDir) {
        const st = file !== undefined ? await stat(file) : undefined;
        part = join(o.partsDir, `${partKey(plan, seg, st)}.mp4`);
        if (existsSync(part)) { report.reused++; parts.push(part); continue; }
        const tmpPart = join(work, `part-${seg.n}.mp4`);
        await run(cmd, partArgs(plan, seg, file, tmpPart));
        await moveInto(tmpPart, part);
      } else {
        part = join(work, `${String(seg.n).padStart(4, '0')}.mp4`);
        await run(cmd, partArgs(plan, seg, file, part));
      }
      report.rendered.push(seg.n);
      parts.push(part);
    }
    if (o.partsDir) {
      const keep = new Set(parts.map((x) => basename(x)));
      // A `.partial` is pruned only once it is an hour old: a newer one may be another render's copy in flight.
      const hourAgo = Date.now() - 3600_000;
      for (const f of await readdir(o.partsDir)) {
        const stale = f.endsWith('.partial') && (await stat(join(o.partsDir, f)).then((x) => x.mtimeMs < hourAgo, () => false));
        if ((f.endsWith('.mp4') && !keep.has(f)) || stale) await rm(join(o.partsDir, f), { force: true });
      }
    }
    const list = join(work, 'list.txt');
    await writeFile(list, parts.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const pictureFile = join(work, 'picture.mp4');
    await run(cmd, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', pictureFile]);
    await mkdir(dirname(o.out), { recursive: true });
    const tmp = `${o.out}.${process.pid}.tmp.mp4`;
    const graph = audioGraph(plan, 1);
    if (graph === undefined) {
      await moveInto(pictureFile, tmp);
      await rename(tmp, o.out);
      return { status: 'written', out: o.out, seconds: plan.seconds, parts: report };
    }
    const graphFile = join(work, 'mix.txt');
    await writeFile(graphFile, graph);
    const inputs: string[] = [];
    for (const a of plan.audio) {
      const file = a.role === 'vo' || a.role === 'narration' || a.role === 'master' ? need(a.src, `${a.role === 'vo' ? `voice-over ${a.asset}` : a.role}`)
        : a.origin === 'project' ? need(a.src, `${a.role === 'music' ? 'music' : 'effect'} ${a.asset}`) : a.src;
      if (a.loop) inputs.push('-stream_loop', '-1');
      inputs.push('-i', file);
    }
    const versionText = o.versionText ?? version?.stdout ?? '';
    const { style } = await runWithFilterFile(filterFileOrder(versionText), (s) =>
      run(cmd, ['-hide_banner', '-loglevel', 'error', '-y', '-i', pictureFile, ...inputs, ...filterFileArgs(s, graphFile), '-map', '0:v', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', fmt(plan.seconds), '-movflags', '+faststart', tmp]));
    await rename(tmp, o.out);
    let lufs: number | undefined;
    try {
      lufs = parseIntegratedLufs(await run(cmd, ['-hide_banner', '-nostats', '-i', o.out, '-map', '0:a', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-']));
    } catch {
      lufs = undefined;
    }
    return { status: 'written', out: o.out, seconds: plan.seconds, ...(lufs !== undefined ? { lufs } : {}), filterStyle: style, parts: report };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// ─────────────────────────────────────────────────────────────────────────
// The rough cut as a review unit (`assemble roughcut`), and picture lock (`assemble lock`)
// ─────────────────────────────────────────────────────────────────────────
//
// `assemble roughcut` renders the project's own cut (no bed flags: what the export would place, with the project's
// approved music and effects, or the master) and records it as ONE unit, `roughcut` (kind `timeline`, stage
// `assemble`), at `pending-review`. Code never writes `approved`: a person approves it, or sends it back, through
// the ordinary decisions. The unit's `cut:<digest>` tag names the cut it shows; the digest covers everything that
// decides its picture and sound (`cutSummary`). A render replaces the file only while nobody is looking at it: when
// there is no unit yet, or a person sent it back (`needs-rework`), when it comes back `pending-review` with a
// "Revised: …" comment saying what changed. A cut that changed under a rough cut waiting for review, or approved, is
// refused with what changed: a person sends it back first.
//
// A send-back on one shot (`sendBackDecisions`) is two `request-changes` in the person's words: one on the picture
// unit the cut shows for that shot (its clip, lip-sync or key frame, or a card), which goes back to its own stage,
// and one on `roughcut` naming the shot. The rough cut waits (`waiting:<unit>` tags) until each is approved again;
// the parts that did not change are reused, so only that span is re-rendered.
//
// Picture lock is a person's `note` on the approved rough cut, in the exact words "lock picture" (`lockDecision`),
// recorded as `lock picture · cut <digest>`. It is in force while the rough cut is approved and still shows that
// cut. When the cut changes (an approved shot is sent back, replaced or moved) it is no longer in force, and the
// next `roughcut` or `lock` run writes "Picture lock cleared (lock <decision id>): …" on the unit (`clearLock`), but
// only when it can read every file the cut is made of: a missing or unreadable file never clears a lock.

export const ROUGHCUT_ID = 'roughcut';
/** Where the rough cut, its parts and its manifests live, inside the project. */
export const ROUGHCUT_DIR = 'cut/rough';
export const ROUGHCUT_NOTICE =
  'This rough cut is a review unit (roughcut, stage assemble): only a person approves it or sends it back, and akuko never approves it. Picture lock is recorded only on the person\'s exact words, "lock picture", once the rough cut is approved.';
const CUT_TAG = 'cut:';
const WAITING_TAG = 'waiting:';
/** The exact reply that locks picture. */
export const LOCK_REPLY = 'lock picture';
const LOCK_NOTE = /^lock picture · cut ([0-9a-f]{16})(?: · via (.+))?$/i;
const LOCK_CLEARED = 'Picture lock cleared';

export type RoughCutRefusal =
  | 'not-exact' | 'not-a-person' | 'unknown-person' | 'no-roughcut' | 'not-approved' | 'out-of-date' | 'already-locked'
  | 'not-reviewable' | 'unknown-shot' | 'nothing-to-send-back' | 'which-unit' | 'invalid';

export class RoughCutError extends Error {
  readonly code: RoughCutRefusal;
  constructor(code: RoughCutRefusal, message: string) {
    super(message);
    this.code = code;
    this.name = 'RoughCutError';
  }
}

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const timeOf = (t: string | undefined): number => (t ? Date.parse(t) : NaN);

/**
 * A file's stamp: its size and a hash of its first, middle and last 64 KiB. It changes when the file is replaced or
 * edited in place (even with the same length), and not when the folder is copied or moved. Undefined when unreadable.
 */
export function fileStamp(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const h = createHash('sha256');
    const CHUNK = 64 * 1024;
    for (const at of [...new Set([0, Math.max(0, Math.floor(size / 2) - CHUNK / 2), Math.max(0, size - CHUNK)])]) {
      const buf = Buffer.alloc(Math.min(CHUNK, size));
      const n = readSync(fd, buf, 0, buf.length, at);
      h.update(buf.subarray(0, n));
    }
    return `${size}:${h.digest('hex').slice(0, 16)}`;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * One line per thing that decides the cut: the frame, each segment (shot or card, frames, source file, its recorded
 * hash and its stamp on disk, the clip's length, move), each sound (with the same). `stampOf` reads a file's stamp
 * (`fileStamp`) from its uri or path, so a file replaced or edited outside akuko still changes the cut.
 */
export function cutSummary(p: AkukoProject, plan: RoughPlan, stampOf?: (uriOrPath: string) => string | undefined): string[] {
  const idOf = (id: string | undefined, src: string | undefined): string => {
    const f = id ? p.assets.find((a) => a.id === id)?.file : undefined;
    const where = f?.uri ?? src;
    const st = where ? stampOf?.(where) : undefined;
    return `${f?.hash ? ` #${f.hash}` : ''}${st ? ` [${st}]` : ''}`;
  };
  const L = [`frame: ${plan.width}x${plan.height} at ${plan.fps.label} fps, ${plan.mode}, ${plan.totalFrames} frames`];
  for (const s of plan.segments) {
    const key = s.source === 'card' ? s.card!.asset : s.shot || '(gap)';
    const asset = s.clip?.asset ?? s.keyframe?.asset ?? s.card?.asset;
    const h = idOf(asset, partUri(s));
    const what = s.source === 'black' ? 'black'
      : `${s.source === 'clip' && s.lipsync ? 'lip-sync clip' : s.source === 'keyframe' ? 'key frame' : s.source} ${asset} (${partUri(s)}${h}${s.clip?.seconds !== undefined ? `, ${fmt(s.clip.seconds)} s` : ''})${s.move ? ` move ${JSON.stringify(s.move)}` : ''}${s.moveSpan ? ` piece ${s.moveSpan.at}/${s.moveSpan.of}` : ''}`;
    L.push(`${key} @${s.at}+${s.frames}: ${what}`);
  }
  for (const a of plan.audio) {
    L.push(`sound ${a.role} ${a.asset ?? a.src} @${fmt(a.atS)}${a.maxS !== undefined ? `+${fmt(a.maxS)}` : ''}: ${a.src}${idOf(a.asset, a.src)}${a.skipS ? ` from ${fmt(a.skipS)} s` : ''}${a.lufs !== undefined ? `, ${a.lufs} LUFS` : ''}${a.ducked ? ', ducked' : ''}${a.loop ? ', looped' : ''}`);
  }
  return L;
}

/** The cut's digest: 16 hex characters of the summary's SHA-256. */
export const cutDigest = (summary: string[]): string => createHash('sha256').update(summary.join('\n')).digest('hex').slice(0, 16);

/** What changed between two summaries, one line per shot, card or sound, in words. */
export function cutChanges(before: string[] | undefined, after: string[]): string[] {
  if (!before) return ['the cut changed (the earlier render\'s manifest is not on disk, so what changed cannot be listed)'];
  const keyOf = (l: string): string => l.split(/ @|: /)[0]!;
  const rest = (l: string): string => l.slice(keyOf(l).length).replace(/^ @/, 'at frame ').replace(/^: /, '');
  const was = new Set(before);
  const now = new Set(after);
  const gone = before.filter((l) => !now.has(l));
  const added = after.filter((l) => !was.has(l));
  const keys = [...new Set([...gone, ...added].map(keyOf))];
  const out = keys.map((k) => {
    const a = gone.filter((l) => keyOf(l) === k).map(rest);
    const b = added.filter((l) => keyOf(l) === k).map(rest);
    if (a.length && b.length) return `${k}: was ${a.join(' and ')}; now ${b.join(' and ')}`;
    if (a.length) return `${k}: no longer in the cut (was ${a.join(' and ')})`;
    return `${k}: new (${b.join(' and ')})`;
  });
  return out.length > 12 ? [...out.slice(0, 12), `and ${out.length - 12} more`] : out;
}

/** The manifest written beside each render: the summary, so the next run can say what changed. */
export interface RoughCutManifest { format: 'akuko-roughcut'; digest: string; rendered_at: string; summary: string[] }
export const manifestUri = (digest: string): string => `${ROUGHCUT_DIR}/roughcut-${digest}.json`;
export const renderUri = (digest: string): string => `${ROUGHCUT_DIR}/roughcut-${digest}.mp4`;

export interface LockInfo { by: string; at: string; digest: string; via?: string; decision: string }

export interface RoughCutStatus {
  /** The digest of the cut as the project stands now. */
  digest: string;
  unit?: Asset;
  /** The cut the unit's file shows (`cut:` tag). */
  rendered?: string;
  /** The unit shows the cut as it is now. */
  current: boolean;
  /** The latest picture lock a person recorded on the unit, in force or not. */
  lock?: LockInfo;
  /** Picture is locked: the lock is on this cut, the rough cut is approved and shows it, and nothing cleared it since. */
  locked: boolean;
  /** Why a recorded lock is not in force. */
  lockVoid?: string;
  /** A lock is not in force, but no "Picture lock cleared" comment says so yet (`clearLock` writes it). */
  clearDue: boolean;
  /** Every lock with no clear yet that is not in force, and why: `clearLock` clears them all in one pass. */
  voidLocks: { lock: LockInfo; why: string }[];
  /** Units a send-back is waiting on (`waiting:` tags), with their status now. */
  waiting: { unit: string; status: string }[];
}

export const roughCutUnit = (p: AkukoProject): Asset | undefined => p.assets.find((a) => a.id === ROUGHCUT_ID);

/** Where the rough cut stands against the cut as it is now (`digest`). Pure. */
export function roughCutStatus(p: AkukoProject, digest: string): RoughCutStatus {
  const unit = roughCutUnit(p);
  const rendered = unit?.tags.find((t) => t.startsWith(CUT_TAG))?.slice(CUT_TAG.length);
  const current = unit !== undefined && unit.file !== undefined && rendered === digest;
  const waiting = (unit?.tags ?? []).filter((t) => t.startsWith(WAITING_TAG)).map((t) => t.slice(WAITING_TAG.length))
    .map((id) => ({ unit: id, status: p.assets.find((a) => a.id === id)?.status ?? 'missing' }));
  // Lock notes by a person, with the same rules as lockDecision: never an agent, and someone in people[] when the
  // project lists people. A clear names the lock it cleared by its decision id, so neither the comments' order (the
  // fold sorts them by time) nor their times (a clock can be wrong) bring a cleared lock back, and a cleared lock dated
  // ahead never hides a newer one. The lock that counts is the latest one not cleared (by time; a tie goes to the later
  // comment); with every one cleared, the latest cleared one is reported.
  const people = p.people ?? [];
  const comments = unit?.comments ?? [];
  const clearOf = (id: string) => comments.find((c) => c.author === 'agent' && c.text.startsWith(`${LOCK_CLEARED} (lock ${id})`));
  let open: LockInfo | undefined;
  let closed: { lock: LockInfo; ts: string } | undefined;
  const openLocks: LockInfo[] = [];
  for (const c of comments) {
    const person = !isAgentAuthor(c.author) && (people.length === 0 || people.some((x) => x.id === c.author));
    const m = c.decision !== undefined && person ? LOCK_NOTE.exec(c.text) : null;
    if (!m) continue;
    const info: LockInfo = { by: c.author, at: c.ts, digest: m[1]!.toLowerCase(), ...(m[2] ? { via: m[2] } : {}), decision: c.decision! };
    const clear = clearOf(c.decision!);
    if (clear) { if (!closed || timeOf(c.ts) >= timeOf(closed.lock.at)) closed = { lock: info, ts: clear.ts }; }
    else {
      openLocks.push(info);
      if (!open || timeOf(c.ts) >= timeOf(open.at)) open = info;
    }
  }
  const lock = open ?? closed?.lock;
  const voidOf = (l: LockInfo): string | undefined => {
    if (l.digest !== digest) return 'the cut changed after it was locked';
    if (unit!.status !== 'approved') return `the rough cut is ${unit!.status} now, not approved`;
    if (rendered !== digest) return 'the rough cut on file is not the locked cut';
    return undefined;
  };
  // Every uncleared lock that is not in force, an older one too (a hand-written note): all are cleared together, so
  // none can come back in force once a newer one is cleared.
  const voidLocks = openLocks.flatMap((l) => { const why = voidOf(l); return why === undefined ? [] : [{ lock: l, why }]; });
  const cleared = open === undefined && closed !== undefined;
  const lockVoid = cleared ? `it was cleared at ${closed!.ts}` : open ? voidOf(open) : undefined;
  const locked = open !== undefined && lockVoid === undefined;
  return { digest, ...(unit ? { unit } : {}), ...(rendered ? { rendered } : {}), current, ...(lock ? { lock } : {}), locked, ...(lockVoid ? { lockVoid } : {}), clearDue: voidLocks.length > 0, voidLocks, waiting };
}

/** One line about picture lock, for the person. */
export function describeLock(s: RoughCutStatus): string {
  if (s.locked) return `Picture is LOCKED: ${s.lock!.by} said "${LOCK_REPLY}" at ${s.lock!.at}${s.lock!.via ? ` (via ${s.lock!.via})` : ''}, on cut ${s.lock!.digest}. Recorded on their word: attested, not proven.`;
  if (s.lock) return `Picture is not locked: the lock ${s.lock.by} recorded at ${s.lock.at} is no longer in force (${s.lockVoid}).`;
  return 'Picture is not locked.';
}

/** A comment on the rough cut, by akuko. */
const agentComment = (text: string, ts: string) => ({ ts, stage: 'assemble' as const, author: 'agent', text });

/**
 * Write "Picture lock cleared: …" on the rough cut when a recorded lock is no longer in force and nothing says so
 * yet. Returns the project unchanged when there is nothing to clear. Pure.
 */
export function clearLock(p: AkukoProject, s: RoughCutStatus, changes: string[], now: Date = new Date()): { project: AkukoProject; cleared: boolean; text?: string } {
  if (!s.clearDue || s.voidLocks.length === 0) return { project: p, cleared: false };
  const q = structuredClone(p);
  const unit = roughCutUnit(q)!;
  const ts = iso(now);
  const texts = s.voidLocks.map(({ lock, why }) => {
    const what = lock.digest !== s.digest && changes.length ? ` Changed: ${changes.join('; ')}.` : '';
    return `${LOCK_CLEARED} (lock ${lock.decision}): ${why} (locked by ${lock.by} at ${lock.at}, cut ${lock.digest}).${what} Picture can be locked again once the new rough cut is approved.`;
  });
  for (const text of texts) unit.comments.push(agentComment(text, ts));
  q.project.updated_at = ts;
  return { project: AkukoProjectSchema.parse(q), cleared: true, text: texts.join('\n') };
}

export type RenderVerdict =
  | { go: true; kind: 'new' | 'revise' | 'missing-file'; message: string }
  | { go: false; code: 'up-to-date' | 'reviewing' | 'approved' | 'unchanged' | 'waiting'; message: string };

/** Whether `roughcut` may render now, and why not. Pure. */
export function renderVerdict(s: RoughCutStatus, o: { fileOnDisk: boolean; anyway?: boolean; changes: string[] }): RenderVerdict {
  const u = s.unit;
  const changed = o.changes.length ? ` Changed: ${o.changes.join('; ')}.` : '';
  const sendBack = 'Only a person sends it back: ask them what should change and record their words (`assemble send-back --shot <id> --text "…"` for one shot, or `review/chat.ts decide --unit roughcut --action send-back --text "…"` for the cut), then run roughcut again.';
  if (!u || u.status === 'pending' || u.status === 'draft' || !u.file) return { go: true, kind: 'new', message: 'No rough cut is on file yet: rendering it.' };
  if (s.current) {
    if (u.status === 'needs-rework' && o.fileOnDisk) {
      return { go: false, code: 'unchanged', message: `The rough cut was sent back, but nothing in the cut has changed since (${s.digest}): change what the person asked for (send the shot back to its stage, or replace the music or a take), then run roughcut again.` };
    }
    return o.fileOnDisk
      ? { go: false, code: 'up-to-date', message: `The rough cut on file is this cut (${s.digest}, ${u.status}): nothing to render.` }
      : { go: true, kind: 'missing-file', message: `The rough cut's file (${u.file.uri}) is missing: rendering the same cut again (its status stays ${u.status}).` };
  }
  if (u.status === 'approved') return { go: false, code: 'approved', message: `The approved rough cut no longer matches the cut.${changed} A new render would replace what the person approved. ${sendBack}` };
  if (u.status === 'pending-review') return { go: false, code: 'reviewing', message: `The rough cut waiting for review no longer matches the cut.${changed} A new render would replace what the person may be watching. ${sendBack}` };
  // needs-rework: a person sent it back.
  const open = s.waiting.filter((w) => w.status !== 'approved');
  if (open.length && !o.anyway) {
    return { go: false, code: 'waiting', message: `The rough cut was sent back for ${open.map((w) => `${w.unit} (${w.status})`).join(', ')}; ${open.length === 1 ? 'it is' : 'they are'} not approved again yet. Re-render once ${open.length === 1 ? 'it is' : 'they are'} (or, only on the person's word, with --anyway).` };
  }
  return { go: true, kind: 'revise', message: `The rough cut was sent back: rendering the revised cut.${changed}` };
}

/**
 * Record a render on the project: the `roughcut` unit (created, or its file and `cut:` tag replaced), at
 * `pending-review` unless the same cut was only rendered again. A revision gets a "Revised: …" comment. The assemble
 * stage shows `in-review` while it waits, once it is open (a `locked` stage, with an earlier stage not approved yet,
 * is left to the decision fold's gating). Never writes `approved`. Pure.
 */
export function recordRender(p: AkukoProject, r: { digest: string; seconds: number; kind: 'new' | 'revise' | 'missing-file'; changes?: string[]; parts?: PartsReport; plan?: RoughPlan; previous?: string }, now: Date = new Date()): AkukoProject {
  const q = structuredClone(p);
  const ts = iso(now);
  const file = { uri: renderUri(r.digest), mime: 'video/mp4', duration_ms: Math.round(r.seconds * 1000) };
  let unit = roughCutUnit(q);
  if (!unit) {
    unit = { id: ROUGHCUT_ID, stage: 'assemble', status: 'pending-review', comments: [], kind: 'timeline', name: 'Rough cut', file, tags: [ROUGHCUT_ID, `${CUT_TAG}${r.digest}`], updated_at: ts } as Asset;
    q.assets.push(unit);
  } else {
    unit.file = file;
    unit.tags = [...unit.tags.filter((t) => !t.startsWith(CUT_TAG) && !t.startsWith(WAITING_TAG)), `${CUT_TAG}${r.digest}`];
    if (!unit.tags.includes(ROUGHCUT_ID)) unit.tags.unshift(ROUGHCUT_ID);
    if (r.kind !== 'missing-file') unit.status = 'pending-review';
    unit.updated_at = ts;
    if (r.kind === 'revise') {
      const which = r.parts && r.plan ? r.parts.rendered.map((n) => r.plan!.segments[n - 1]).map((s) => (s ? s.shot || s.card?.asset || `gap at ${fmt(secs(s.at, r.plan!.fps))} s` : '')).filter(Boolean) : [];
      const parts = r.parts ? ` Re-rendered ${r.parts.rendered.length} part(s)${which.length ? ` (${[...new Set(which)].join(', ')})` : ''}; ${r.parts.reused} reused unchanged.` : '';
      const changes = r.changes?.length ? ` What changed: ${r.changes.join('; ')}.` : '';
      unit.comments.push(agentComment(`Revised: re-rendered after it was sent back.${changes}${parts} The earlier render${r.previous ? ` (${r.previous})` : ''} is kept.`, ts));
    }
  }
  if (q.stages.assemble.state !== 'locked' && unit.status === 'pending-review') q.stages.assemble = { state: 'in-review' };
  q.project.updated_at = ts;
  return AkukoProjectSchema.parse(q);
}

/** Mark the units a send-back waits on, so the rough cut is re-rendered only once they are approved again. Pure. */
export function markWaiting(p: AkukoProject, units: string[]): AkukoProject {
  const q = structuredClone(p);
  const unit = roughCutUnit(q);
  if (!unit) return p;
  for (const u of units) if (!unit.tags.includes(`${WAITING_TAG}${u}`)) unit.tags.push(`${WAITING_TAG}${u}`);
  return AkukoProjectSchema.parse(q);
}

/** The picture units the cut shows for a shot (or a card): clip, lip-sync, key frame or card, in film order. */
export function pictureUnitsOf(plan: RoughPlan, id: string): string[] {
  const segs = plan.segments.filter((s) => s.shot === id || s.card?.asset === id);
  return [...new Set(segs.map((s) => s.card?.asset ?? s.clip?.asset ?? s.keyframe?.asset).filter((x): x is string => x !== undefined))];
}

/**
 * A person's send-back of one shot (or card) from the rough cut: a `request-changes` on the picture unit the cut
 * shows for it (back to its own stage), and one on `roughcut` naming it, both in the person's words. Writes nothing.
 */
export function sendBackDecisions(p: AkukoProject, plan: RoughPlan, input: { shot: string; text?: string; unit?: string; by?: string; at?: string }): { decisions: Decision[]; unit: string } {
  const rc = roughCutUnit(p);
  if (!rc || !rc.file) throw new RoughCutError('no-roughcut', 'There is no rough cut to send back yet: run assemble roughcut first.');
  if (!['pending-review', 'approved', 'needs-rework'].includes(rc.status)) throw new RoughCutError('not-reviewable', `The rough cut is ${rc.status}: there is nothing to send back yet.`);
  const known = p.shots.some((s) => s.id === input.shot) || p.assets.some((a) => a.id === input.shot && a.kind === 'card');
  if (!known) throw new RoughCutError('unknown-shot', `There is no shot or card "${input.shot}" in this project.`);
  const units = pictureUnitsOf(plan, input.shot);
  if (units.length === 0) throw new RoughCutError('nothing-to-send-back', `${input.shot} is black (or not in the cut): nothing approved is shown for it, so there is nothing to send back. Tell the person what is missing instead.`);
  let unit = input.unit;
  if (unit === undefined) {
    if (units.length > 1) throw new RoughCutError('which-unit', `The cut shows ${units.join(' and ')} for ${input.shot}: ask the person which one should change, then pass --unit <id>.`);
    unit = units[0]!;
  } else if (!units.includes(unit)) throw new RoughCutError('which-unit', `${unit} is not what the cut shows for ${input.shot} (it shows ${units.join(', ')}).`);
  const at = input.at ?? iso(new Date());
  const text = input.text?.trim();
  if (!text) throw new RoughCutError('invalid', 'A send-back needs what should change, in the person\'s own words (--text).');
  const decisions = [
    ...decideUnit(p, { unit, action: 'send-back', text, ...(input.by ? { by: input.by } : {}), at }),
    ...decideUnit(p, { unit: ROUGHCUT_ID, action: 'send-back', text: `${input.shot}: ${text}`, ...(input.by ? { by: input.by } : {}), at }),
  ];
  return { decisions, unit };
}

/**
 * Picture lock, from the person's exact words "lock picture": one `note` on the approved rough cut, text
 * `lock picture · cut <digest>[ · via <how>]`, as a `chat@1` decision folded like any other. Refuses anything but
 * the exact words, an agent name, someone not in `people[]` (when the project lists people), a rough cut that is not
 * approved or no longer shows the cut, and a picture already locked. Writes nothing.
 */
export function lockDecision(p: AkukoProject, s: RoughCutStatus, input: { said?: string; by?: string; via?: string; at?: string; id?: string }): Decision {
  const said = (input.said ?? '').trim().replace(/[.!]+$/, '');
  if (said.toLowerCase() !== LOCK_REPLY) throw new RoughCutError('not-exact', `Picture is locked only on the exact words "${LOCK_REPLY}"${said ? `, not "${said}"` : ''}. Ask the person; never infer it from "looks good", "approved" or "ship it".`);
  const by = input.by?.trim() || 'you';
  if (isAgentAuthor(by)) throw new RoughCutError('not-a-person', `"${by}" is an agent name: only a person locks picture.`);
  const people = p.people ?? [];
  if (people.length > 0 && !people.some((x) => x.id === by)) throw new RoughCutError('unknown-person', `"${by}" is not in this project's people (${people.map((x) => x.id).join(', ')}). Pass --by with their id.`);
  const u = s.unit;
  if (!u || !u.file) throw new RoughCutError('no-roughcut', 'There is no rough cut yet: run assemble roughcut, and have a person approve it, first.');
  if (u.status !== 'approved') throw new RoughCutError('not-approved', `The rough cut is ${u.status}: a person approves it first (on the board, or "approve roughcut" in chat), then locks picture.`);
  if (!s.current) throw new RoughCutError('out-of-date', `The approved rough cut no longer matches the cut (it shows ${s.rendered ?? 'nothing'}, the cut is now ${s.digest}): it has to be sent back and rendered again before picture can be locked.`);
  if (s.locked) throw new RoughCutError('already-locked', describeLock(s));
  const via = input.via?.trim().replace(/\s+/g, ' ');
  return DecisionSchema.parse({
    id: input.id ?? randomUUID(), unit: ROUGHCUT_ID, stage: u.stage, by, at: input.at ?? iso(new Date()), view: CHAT_VIEW, action: 'note',
    text: `${LOCK_REPLY} · cut ${s.digest}${via ? ` · via ${via}` : ''}`,
  });
}
