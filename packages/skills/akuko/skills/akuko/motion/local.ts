/**
 * akuko — lyric videos and visualizers: shots rendered on this machine with HyperFrames, at no provider spend.
 *
 * A shot whose kind (its `intent`, `treatment.ts#localTreatmentOf`) is `lyric-card` or `visualizer` is not sent to
 * a video model. It is made here from its approved key frame:
 *
 *   lyric-card   the lyric lines that overlap the shot, typeset over the key frame (with its move), each card
 *                on screen from its line's in time to its out time, both on whole frames of the master clock
 *   visualizer   the key frame pulsing on the beat grid and swaying once, as a loop: the state at the loop's end
 *                is the state at its start, and the file runs one frame past the loop, so its last frame is its first
 *
 * The result is the shot's `<shot>_clip` unit (provider `hyperframes`, model = the pinned HyperFrames), recorded at
 * `pending-review`: only a person approves it, and the rough cut and the Resolve export place it like any approved
 * clip. Nothing here touches the spend ledger, the budget or a provider.
 *
 * The type style is a bible style entry with role `typography` (`type-style`), also `pending-review` until a person
 * approves it. It holds `key: value` notes; `typeStyleOf` reads them and keeps to the vendored fonts.
 *
 * Pure parts: `typeStyleOf`, `planLocal`, `visualizerTweens`, `tweenValueAt`. The rest stages a HyperFrames project,
 * renders it through `engines/hyperframes/cli.ts` (the render function is injectable, so tests never launch a browser)
 * and records the unit.
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLyricLine, type BeatGrid } from '../audio/beat-grid.ts';
import { removedAt, type AkukoProject, type Asset, type AudioLine, type BibleEntry, type Shot, type StillMove } from '../schema/akuko-project.ts';
import type { HostAdapter } from '../hosts/types.ts';
import { previewMove } from '../assemble/preview.ts';
import { parseFps, type Fps } from '../handoff/timecode.ts';
import { localPath } from '../handoff/write.ts';
import { probeMp4Bytes } from '../handoff/probe.ts';
import { hostHtml, type BlockId } from '../engines/hyperframes/blocks.ts';
import { HYPERFRAMES_VERSION, render, type EngineOptions, type RenderOptions, type RenderResult } from '../engines/hyperframes/cli.ts';
import { CLIP_TAG, LOCAL_TAG } from './stage.ts';
import { TYPOGRAPHY_ID, TYPOGRAPHY_ROLE, isTypography, localTreatmentOf, type LocalTreatment } from './treatment.ts';

export { TYPOGRAPHY_ID };

const STAGE = 'motion' as const;

// ── typography ───────────────────────────────────────────────────────────

/** Vendored families and the weights shipped for each (`blocks/fonts/README.md`): nothing is fetched at render time. */
export const FONT_WEIGHTS: Readonly<Record<string, readonly number[]>> = {
  Inter: [400, 500, 600, 700],
  Newsreader: [400, 600, 700],
  'JetBrains Mono': [400, 600],
};

export interface TypeStyle {
  font: string;
  weight: number;
  /** px on a 1920 x 1080 frame. */
  size: number;
  color: string;
  textCase: 'none' | 'upper' | 'lower';
  align: 'left' | 'center' | 'right';
  position: 'lower' | 'center' | 'upper';
  shadow: boolean;
  /** s a card takes to arrive and to leave. */
  fade: number;
}

export const DEFAULT_TYPE_STYLE: Readonly<TypeStyle> = {
  font: 'Inter', weight: 700, size: 72, color: '#f5efe6', textCase: 'none', align: 'center', position: 'lower', shadow: true, fade: 0.12,
};

/** The notes a new typography entry carries: the defaults, in the form a person edits them. */
export const typeStyleNotes = (s: TypeStyle = DEFAULT_TYPE_STYLE): string[] => [
  `font: ${s.font}`, `weight: ${s.weight}`, `size: ${s.size}`, `color: ${s.color}`, `case: ${s.textCase}`,
  `align: ${s.align}`, `position: ${s.position}`, `shadow: ${s.shadow ? 'yes' : 'no'}`, `fade: ${s.fade}`,
];

const nearest = (n: number, from: readonly number[]): number => from.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));

/** The type style a typography entry holds. A note that cannot be read is named in `issues` and the default is used for it. */
export function typeStyleOf(entry: Pick<BibleEntry, 'notes'> | undefined): { style: TypeStyle; issues: string[] } {
  const style: TypeStyle = { ...DEFAULT_TYPE_STYLE };
  const issues: string[] = [];
  const oneOf = <T extends string>(key: string, v: string, allowed: readonly T[]): T | undefined => {
    if ((allowed as readonly string[]).includes(v)) return v as T;
    issues.push(`${key}: "${v}" is not one of ${allowed.join(', ')}; using ${String(style[key === 'case' ? 'textCase' : (key as 'align' | 'position')])}`);
    return undefined;
  };
  for (const raw of entry?.notes ?? []) {
    const m = /^\s*([a-z]+)\s*:\s*(.+?)\s*$/i.exec(raw);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const v = m[2]!;
    switch (key) {
      case 'font': {
        const fam = Object.keys(FONT_WEIGHTS).find((f) => f.toLowerCase() === v.toLowerCase());
        if (fam) style.font = fam;
        else issues.push(`font: "${v}" is not a vendored font (${Object.keys(FONT_WEIGHTS).join(', ')}); using ${style.font}`);
        break;
      }
      case 'weight': if (Number.isFinite(Number(v))) style.weight = Number(v); else issues.push(`weight: "${v}" is not a number`); break;
      case 'size': if (Number(v) >= 24 && Number(v) <= 200) style.size = Number(v); else issues.push(`size: "${v}" is not between 24 and 200 px`); break;
      case 'color': if (/^#[0-9a-f]{6}$/i.test(v)) style.color = v.toLowerCase(); else issues.push(`color: "${v}" is not a #rrggbb colour`); break;
      case 'case': style.textCase = oneOf('case', v, ['none', 'upper', 'lower'] as const) ?? style.textCase; break;
      case 'align': style.align = oneOf('align', v, ['left', 'center', 'right'] as const) ?? style.align; break;
      case 'position': style.position = oneOf('position', v, ['lower', 'center', 'upper'] as const) ?? style.position; break;
      case 'shadow': if (/^(yes|no|true|false)$/i.test(v)) style.shadow = /^(yes|true)$/i.test(v); else issues.push(`shadow: "${v}" is not yes or no`); break;
      case 'fade': if (Number(v) >= 0 && Number(v) <= 1) style.fade = Number(v); else issues.push(`fade: "${v}" is not between 0 and 1 s`); break;
      default: break; // any other note is the person's, kept as it is
    }
  }
  style.weight = nearest(style.weight, FONT_WEIGHTS[style.font]!);
  return { style, issues };
}

/** The project's typography entry (live), if it has one. */
export const typographyOf = (p: AkukoProject): BibleEntry | undefined => p.bible.styles.find((e) => isTypography(e) && removedAt(p, e) === undefined);

/**
 * Make sure the project has its typography entry: a style entry with role `typography` at `pending-review`, holding the
 * default style as notes for the person to change and approve. Never approves it; never changes one that exists.
 */
export function ensureTypography(project: AkukoProject, now: string): { project: AkukoProject; created: boolean } {
  if (typographyOf(project)) return { project, created: false };
  const p = structuredClone(project);
  p.bible.styles.push({
    id: TYPOGRAPHY_ID, stage: 'bible', status: 'pending-review', comments: [], updated_at: now,
    name: 'Typography', role: TYPOGRAPHY_ROLE,
    description: 'How the lyric cards are set: the font, size, colour, case, alignment and where on the frame. A starting point; change the notes and approve when it reads well.',
    notes: typeStyleNotes(), refs: [],
  });
  return { project: p, created: true };
}

// ── planning ─────────────────────────────────────────────────────────────

/** Code points the vendored fonts (latin and latin-ext subsets) cover: Latin letters with their marks, the Yoruba and Igbo dot-below letters, general punctuation. */
const COVERED = [[0x20, 0x24f], [0x2b0, 0x2ff], [0x300, 0x301], [0x303, 0x304], [0x308, 0x309], [0x323, 0x323], [0x329, 0x329], [0x1e00, 0x1eff], [0x2000, 0x206f], [0x20a0, 0x20bf], [0x2113, 0x2113], [0x2212, 0x2212], [0xfeff, 0xfeff]] as const;

/** One warning per line whose text has characters the vendored fonts do not have (Greek, Cyrillic, Arabic, CJK...): they would fall back to another font. */
export function glyphWarnings(text: string): string[] {
  const odd = [...new Set([...text].filter((c) => { const cp = c.codePointAt(0)!; return !COVERED.some(([a, b]) => cp >= a && cp <= b); }))];
  return odd.length ? [`"${text.length > 32 ? `${text.slice(0, 32)}...` : text}" has characters the vendored fonts do not cover (${odd.slice(0, 6).join(' ')}); they would be drawn in a fallback font. Only Latin text, including the Yoruba and Igbo dot-below letters, is set in the type style.`] : [];
}

export interface CardPlan {
  /** The lyric line (`lyric-<n>`) and its words. */
  line: string;
  text: string;
  /** Whole frames into the clip (the master clock's frame grid), from `in_f` to `out_f`. */
  in_f: number;
  out_f: number;
  /** The same in seconds (`frames / fps`). */
  in: number;
  out: number;
  /** The line starts before this shot / runs past its end: the card is on screen at the cut, so it does not fade in / out there. */
  clipIn: boolean;
  clipOut: boolean;
}

export interface Tween {
  target: 'pulse' | 'sway' | 'glow';
  prop: 'scale' | 'x' | 'opacity';
  from: number;
  to: number;
  at: number;
  dur: number;
  ease: 'none' | 'sine.inOut';
}

export interface LocalUnitPlan {
  /** `<shot>_clip`. */
  unit: string;
  shot: string;
  treatment: LocalTreatment;
  film: { in_s: number; out_s: number };
  fps: number;
  /** Frames the shot's slot covers on the master clock (`round(out x fps) - round(in x fps)`). */
  slotFrames: number;
  /** One loop (a visualizer) or the slot (lyric cards), in frames; the file is one frame longer. */
  loopFrames: number;
  /** Frames in the file: `loopFrames + 1`, so it always covers the slot and a loop ends on its first frame. */
  frames: number;
  keyframe?: { asset: string; uri: string; hash?: string };
  move?: StillMove;
  cards: CardPlan[];
  tweens: Tween[];
  /** Why it cannot be rendered yet. */
  waiting?: string;
  /** What the render depends on: a changed key frame, line, grid or type style gives a different key. */
  key?: string;
}

const SWAY_PX = 40;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The beat instants of a grid: its own `beats_s`, else each bar split at the tempo. */
export function beatTimes(g: BeatGrid): number[] {
  if (g.beats_s && g.beats_s.length > 0) return [...g.beats_s];
  // Each bar is split by its own length (a tempo change moves the next downbeat), into as many beats as the tempo says it holds.
  const beat = 60 / g.bpm;
  const ds = g.downbeats_s;
  const bars = ds.slice(1).map((d, i) => d - ds[i]!).sort((a, b) => a - b);
  // The meter is worked out once, from the median bar, so a bar that is a little off does not gain or lose a beat.
  const raw = (bars.length ? bars[Math.floor(bars.length / 2)]! : beat * 4) / beat;
  const perBar = Math.abs(raw - Math.round(raw)) <= 0.15 ? Math.max(1, Math.round(raw)) : 4; // a bar that is not a whole number of beats is read as 4/4
  const out: number[] = [];
  ds.forEach((d, i) => {
    const end = ds[i + 1] ?? d + (d - (ds[i - 1] ?? d - beat * perBar));
    for (let k = 0; k < perBar; k++) out.push(d + ((end - d) * k) / perBar);
  });
  return out;
}

/**
 * The visualizer's tweens for a loop of `loopFrames` at `fps`. `marks` are the beats as frames into the loop; each is
 * `down` when it is a downbeat. Every beat starts and ends at rest (scale 1, glow 0) and the sway goes out and back, so the
 * state at `loopFrames / fps` equals the state at 0.
 */
export function visualizerTweens(loopFrames: number, fps: number, marks: { f: number; down: boolean }[]): Tween[] {
  const loopS = loopFrames / fps;
  const out: Tween[] = [
    { target: 'sway', prop: 'x', from: 0, to: SWAY_PX, at: 0, dur: loopS / 2, ease: 'sine.inOut' },
    { target: 'sway', prop: 'x', from: SWAY_PX, to: 0, at: loopS / 2, dur: loopS / 2, ease: 'sine.inOut' },
  ];
  const sorted = [...marks].filter((m) => m.f >= 0 && m.f < loopFrames).sort((a, b) => a.f - b.f);
  sorted.forEach((m, i) => {
    const next = sorted[i + 1]?.f ?? loopFrames;
    const seg = (next - m.f) / fps;
    if (next - m.f < 3) return; // too short to read as a pulse
    const at = m.f / fps;
    const up = seg * 0.3;
    const peak = m.down ? 1.07 : 1.035;
    const glow = m.down ? 0.5 : 0.2;
    out.push(
      { target: 'pulse', prop: 'scale', from: 1, to: peak, at, dur: up, ease: 'sine.inOut' },
      { target: 'pulse', prop: 'scale', from: peak, to: 1, at: at + up, dur: seg - up, ease: 'sine.inOut' },
      { target: 'glow', prop: 'opacity', from: 0, to: glow, at, dur: up, ease: 'sine.inOut' },
      { target: 'glow', prop: 'opacity', from: glow, to: 0, at: at + up, dur: seg - up, ease: 'sine.inOut' },
    );
  });
  return out;
}

const ease = (name: Tween['ease'], p: number): number => (name === 'none' ? p : -(Math.cos(Math.PI * p) - 1) / 2);

/** What the composition shows for `prop` of `target` at `t` seconds: the same rule GSAP applies to these tweens. Rest is `rest`. */
export function tweenValueAt(tweens: Tween[], target: Tween['target'], prop: Tween['prop'], t: number, rest = prop === 'scale' ? 1 : 0): number {
  const mine = tweens.filter((w) => w.target === target && w.prop === prop).sort((a, b) => a.at - b.at);
  let value = rest;
  for (const w of mine) {
    if (t < w.at) break;
    const p = Math.min(1, (t - w.at) / w.dur);
    value = w.from + (w.to - w.from) * ease(w.ease, p);
  }
  return value;
}

const keyframeOf = (p: AkukoProject, shot: Shot): Asset | undefined =>
  p.assets.find((a) => a.id === `${shot.id}_keyframe` && a.kind === 'keyframe' && a.status === 'approved' && a.file !== undefined && removedAt(p, a) === undefined);

export interface LocalPlan { units: LocalUnitPlan[]; style: TypeStyle; issues: string[] }

/**
 * Which shots are made here and with what. Pure: reads the project and the grid. A shot that cannot be made yet is
 * in `units` with `waiting` set. `only` limits it to some shots.
 */
export function planLocal(p: AkukoProject, o: { grid?: BeatGrid; only?: string[] } = {}): LocalPlan {
  const fps: Fps = parseFps(p.project.fps ?? undefined);
  const f = fps.nominal; // the rate HyperFrames renders at: time inside a clip is frame / f
  const rate = fps.den / fps.num; // the film's real rate (23.976, 29.97): frames are counted as the export counts them (handoff/master.ts)
  const fr = (s: number): number => Math.floor(s * rate + 0.5 + 1e-9);
  const { style, issues } = typeStyleOf(typographyOf(p));
  const lines: AudioLine[] = (p.audio.lines ?? []).filter((l) => isLyricLine(l) && (l.text ?? '').trim() !== '');
  const beats = o.grid ? beatTimes(o.grid) : [];
  const downs = o.grid?.downbeats_s ?? [];
  const units: LocalUnitPlan[] = [];
  for (const shot of p.shots) {
    const treatment = localTreatmentOf(shot);
    if (treatment === undefined || removedAt(p, shot) !== undefined) continue;
    if (o.only && !o.only.includes(shot.id)) continue;
    const base = { unit: `${shot.id}_clip`, shot: shot.id, treatment, fps: f, cards: [] as CardPlan[], tweens: [] as Tween[] };
    if (shot.film === undefined) { units.push({ ...base, film: { in_s: 0, out_s: 0 }, slotFrames: 0, loopFrames: 0, frames: 0, waiting: 'the shot has no film time on the master' }); continue; }
    const inF = fr(shot.film.in_s);
    const slotFrames = fr(shot.film.out_s) - inF;
    const unit: LocalUnitPlan = { ...base, film: { in_s: shot.film.in_s, out_s: shot.film.out_s }, slotFrames, loopFrames: slotFrames, frames: slotFrames + 1 };
    if (slotFrames < 1) { units.push({ ...unit, waiting: 'the shot is shorter than one frame' }); continue; }
    const kf = keyframeOf(p, shot);
    if (!kf) { units.push({ ...unit, waiting: 'its key frame is not approved yet' }); continue; }
    unit.keyframe = { asset: kf.id, uri: kf.file!.uri, ...(kf.file!.hash ? { hash: kf.file!.hash } : {}) };
    const mv = previewMove(shot).move;
    if (mv) unit.move = mv;
    if (treatment === 'lyric-card') {
      for (const l of lines) {
        if (!(l.film_out_s > shot.film.in_s && l.film_in_s < shot.film.out_s)) continue;
        const ra = fr(l.film_in_s) - inF;
        const rb = fr(l.film_out_s) - inF;
        const a = Math.max(0, ra);
        const b = Math.min(slotFrames, rb);
        if (b - a < 1) continue;
        unit.cards.push({ line: l.id, text: l.text!.trim(), in_f: a, out_f: b, in: a / f, out: b / f, clipIn: ra < 0, clipOut: rb > slotFrames });
        for (const w of glyphWarnings(l.text!)) if (!issues.includes(w)) issues.push(w);
      }
      if (unit.cards.length === 0) { units.push({ ...unit, waiting: 'no lyric line falls inside the shot' }); continue; }
    } else {
      if (!o.grid) { units.push({ ...unit, waiting: 'there is no beat grid (audio/beat-grid.json)' }); continue; }
      const marks = beats
        .map((b) => ({ f: fr(b) - inF, down: downs.some((d) => fr(d) === fr(b)) }))
        .filter((m) => m.f >= 0 && m.f < slotFrames);
      unit.tweens = visualizerTweens(slotFrames, f, marks);
    }
    unit.key = sha(JSON.stringify([treatment, kf.file!.hash ?? kf.file!.uri, unit.move ?? null, f, slotFrames, unit.cards, unit.tweens, treatment === 'lyric-card' ? style : null, HYPERFRAMES_VERSION])).slice(0, 16);
    units.push(unit);
  }
  return { units, style, issues };
}

// ── rendering ────────────────────────────────────────────────────────────

const here = dirname(fileURLToPath(import.meta.url));
export const BLOCKS_DIR = join(here, '..', 'blocks');

const blockOf = (t: LocalTreatment): BlockId => t;

/** The HyperFrames `variable values` for one unit. */
export function blockValues(u: LocalUnitPlan, style: TypeStyle, src: string): Record<string, string | number | boolean> {
  const duration = u.frames / u.fps;
  if (u.treatment === 'visualizer') return { src, duration: u.loopFrames / u.fps, tweens: JSON.stringify(u.tweens) };
  return {
    src, duration,
    ...(u.move ? { fromScale: u.move.from_scale, toScale: u.move.to_scale, x: u.move.x, y: u.move.y } : {}),
    cards: JSON.stringify(u.cards.map((c) => ({ text: c.text, in: c.in, out: c.out, ...(c.clipIn ? { ci: 1 } : {}), ...(c.clipOut ? { co: 1 } : {}) }))),
    font: style.font, weight: style.weight, size: style.size, color: style.color, textCase: style.textCase,
    align: style.align, position: style.position, shadow: style.shadow, fade: style.fade,
  };
}

/** Lay a HyperFrames project for one unit under `dir`: index.html, its block, the vendored fonts and the key frame. Returns the project folder. */
export async function stageLocal(dir: string, u: LocalUnitPlan, style: TypeStyle, keyframeFile: string, blocksDir: string = BLOCKS_DIR): Promise<string> {
  const block = blockOf(u.treatment);
  await mkdir(join(dir, 'compositions'), { recursive: true });
  await mkdir(join(dir, 'fonts'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  for (const f of await readdir(join(blocksDir, 'fonts'))) if (f.endsWith('.woff2')) await copyFile(join(blocksDir, 'fonts', f), join(dir, 'fonts', f));
  await copyFile(join(blocksDir, 'compositions', `${block}.html`), join(dir, 'compositions', `${block}.html`));
  const src = `assets/keyframe${extname(keyframeFile).toLowerCase() || '.png'}`;
  await copyFile(keyframeFile, join(dir, ...src.split('/')));
  await writeFile(join(dir, 'index.html'), hostHtml(block, { duration: u.frames / u.fps, values: blockValues(u, style, src) }), 'utf8');
  return dir;
}

export interface RunLocalOptions {
  /** The project folder: key frames are read from it. */
  projectDir: string;
  grid?: BeatGrid;
  only?: string[];
  /** Render at half the frame rate for a quick look, into `motion/drafts/`. Nothing is recorded (a draft is not the clip), and it is allowed before the type style is approved. */
  draft?: boolean;
  engine?: EngineOptions;
  /** Injected in tests. Default: HyperFrames' own render. */
  render?: (dir: string, o: RenderOptions, e?: EngineOptions) => Promise<RenderResult>;
  blocksDir?: string;
  now?: () => string;
}

export interface LocalResult {
  project: AkukoProject;
  /** Units made now. */
  rendered: string[];
  /** Units whose file already matches what would be rendered. */
  current: string[];
  /** Units not made, with the reason. */
  skipped: { unit: string; why: string }[];
  /** Units approved by a person whose inputs have changed since: not touched. */
  stale: string[];
  /** Units a person sent back whose inputs have not changed: nothing to make differently, so not made again. */
  sentBack: string[];
  notes: string[];
}

const isoNow = (): string => new Date().toISOString();

/**
 * A render that exited cleanly but is too short to cover its slot (a browser that died mid-render can do this): why it is
 * refused, or undefined when it is long enough or its length cannot be read. HyperFrames' own frame count is trusted first,
 * then the file's movie header.
 */
export function shortRender(r: Pick<RenderResult, 'frames'>, data: Uint8Array, u: Pick<LocalUnitPlan, 'frames' | 'fps' | 'unit'>): string | undefined {
  if (r.frames !== null && r.frames !== undefined && r.frames < u.frames) return `the render has ${r.frames} frames, not the ${u.frames} the shot needs; it was not recorded (run it again)`;
  const seconds = probeMp4Bytes(data).durationS;
  if (seconds !== undefined && seconds < (u.frames - 0.5) / u.fps) return `the render is ${seconds.toFixed(2)} s, shorter than the ${(u.frames / u.fps).toFixed(2)} s the shot needs; it was not recorded (run it again)`;
  return undefined;
}

/**
 * Make every shot that is lyric-card or visualizer and ready, and record each as `<shot>_clip` at `pending-review`.
 * Writes the typography entry first when a lyric-card shot is planned and none exists. Costs nothing and writes no ledger entry.
 */
export async function runLocal(host: Pick<HostAdapter, 'readState' | 'writeState' | 'storeAsset'>, o: RunLocalOptions): Promise<LocalResult> {
  const now = o.now ?? isoNow;
  let project = await host.readState();
  const notes: string[] = [];
  const first = planLocal(project, { ...(o.grid ? { grid: o.grid } : {}), ...(o.only ? { only: o.only } : {}) });
  if (first.units.some((u) => u.treatment === 'lyric-card') && !typographyOf(project)) {
    const e = ensureTypography(project, now());
    project = e.project;
    await host.writeState(project);
    notes.push('Added the typography entry "type-style" at pending-review: the cards use its default style until a person changes and approves it.');
  }
  const plan = planLocal(project, { ...(o.grid ? { grid: o.grid } : {}), ...(o.only ? { only: o.only } : {}) });
  const result: LocalResult = { project, rendered: [], current: [], skipped: [], stale: [], sentBack: [], notes };
  for (const i of plan.issues) notes.push(`Typography: ${i}.`);
  const typo = typographyOf(project);
  // The type style gates the real lyric clips: a person approves it first (or looks at a --draft).
  const typeHeld = !o.draft && typo !== undefined && typo.status !== 'approved';
  if (plan.units.some((u) => u.treatment === 'lyric-card') && typo && typo.status !== 'approved') {
    notes.push(o.draft ? 'The typography is not approved yet; this draft is set in it as it stands.' : 'The typography (type-style) is not approved yet, so no lyric-card clip is made. Ask the person to approve it (or change its notes first); --draft shows the cards before then. Visualizers are not held.');
  }
  const doRender = o.render ?? render;
  const work = await mkdtemp(join(tmpdir(), 'akuko-local-'));
  try {
    for (const u of plan.units) {
      if (u.waiting || !u.keyframe || !u.key) { result.skipped.push({ unit: u.unit, why: u.waiting ?? 'not ready' }); continue; }
      const existing = project.assets.find((a) => a.id === u.unit);
      const tag = `render:${u.key}`;
      if (!o.draft) {
        if (u.treatment === 'lyric-card' && typeHeld) { result.skipped.push({ unit: u.unit, why: 'the typography is not approved yet' }); continue; }
        if (existing?.tags.includes(tag) && existing.file) { (existing.status === 'needs-rework' ? result.sentBack : result.current).push(u.unit); continue; }
        if (existing && !existing.tags.includes(LOCAL_TAG)) {
          result.skipped.push({ unit: u.unit, why: 'the shot already has a clip that was not made here; it is never overwritten (treat the shot `still` or remove that clip first)' });
          continue;
        }
        if (existing?.status === 'approved') { result.stale.push(u.unit); continue; }
      }
      const dir = join(work, u.shot);
      const out = o.draft ? join(o.projectDir, 'motion', 'drafts', `${u.shot}_draft.mp4`) : join(work, `${u.shot}.mp4`);
      if (o.draft) await mkdir(dirname(out), { recursive: true });
      await stageLocal(dir, u, plan.style, localPath(o.projectDir, u.keyframe.uri)!, o.blocksDir);
      // A draft leaves the frame rate to HyperFrames' draft profile (half rate); the real clip is at the film's.
      const r = await doRender(dir, { output: out, profile: o.draft ? 'draft' : 'final', ...(o.draft ? {} : { fps: u.fps }) }, o.engine);
      if (o.draft) { result.notes.push(`${u.unit}: draft rendered to ${join('motion', 'drafts', `${u.shot}_draft.mp4`)}; nothing recorded.`); continue; }
      const data = new Uint8Array(await readFile(out));
      const short = shortRender(r, data, u);
      if (short) { result.skipped.push({ unit: u.unit, why: short }); continue; }
      const stored = await host.storeAsset({
        kind: 'clip', filename: `${u.shot}_clip.mp4`, mime: 'video/mp4', data, owner: u.shot,
        provider: 'hyperframes', model: `hyperframes@${HYPERFRAMES_VERSION}`,
        tags: [CLIP_TAG, LOCAL_TAG, `treatment:${u.treatment}`, tag],
      });
      const unit: Asset = { ...stored, id: u.unit, stage: STAGE, film: { in_s: u.film.in_s, out_s: u.film.out_s }, status: 'pending-review', updated_at: now(), comments: existing?.comments ?? [] };
      project = { ...project, assets: existing ? project.assets.map((a) => (a.id === u.unit ? unit : a)) : [...project.assets, unit] };
      await host.writeState(project);
      result.rendered.push(u.unit);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  result.project = project;
  return result;
}

/** One line per unit, for the person: what is made, what waits, what is stale. Free and read-only. */
export function describeLocal(plan: LocalPlan, project: AkukoProject): string[] {
  if (plan.units.length === 0) return ['No shot is a lyric-card or visualizer shot. Set a shot\'s kind in the breakdown proposal (kind: "lyric-card" or "visualizer").'];
  return plan.units.map((u) => {
    const a = project.assets.find((x) => x.id === u.unit);
    const have = a?.file ? (u.key && a.tags.includes(`render:${u.key}`) ? `made, ${a.status}` : `made earlier, ${a.status}; inputs changed since`) : 'not made';
    const what = u.treatment === 'lyric-card' ? `${u.cards.length} card${u.cards.length === 1 ? '' : 's'}` : `${u.tweens.filter((t) => t.target === 'pulse').length / 2} beat pulses`;
    return `${u.unit}: ${u.treatment}, ${u.waiting ? `waiting: ${u.waiting}` : `${what}, ${u.slotFrames} frames at ${u.fps} fps; ${have}`}`;
  });
}
