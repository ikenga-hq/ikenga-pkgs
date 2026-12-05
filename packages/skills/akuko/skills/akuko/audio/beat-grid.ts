/**
 * akuko — the beat grid of a song: its tempo, bar starts, beats and sections,
 * in seconds on the master clock (0 = the master's first sample). The
 * music-video profile cuts on it (`../breakdown/song.ts`).
 *
 * Where it comes from:
 *   - `studio-beat-detect` (librosa): `beat_detect.py` writes bpm, downbeats,
 *     beats and onsets in milliseconds; `fromBeatDetect()` maps that to seconds.
 *     akuko runs the script, it never copies or changes it.
 *   - by hand: a `BeatGrid` JSON with `source: "manual"`, or a tempo, a first
 *     bar and a meter (`gridFromTempo()`), when librosa is not installed or got
 *     the bars wrong.
 * Sections come from the person's song map (`parseSongMap()`): beat detection
 * does not name them.
 *
 * Where it is kept: a file beside `akuko.json`, `audio/beat-grid.json`, also
 * recorded as an intake asset the person reviews. Read and write it ONLY
 * through `readBeatGrid()` / `writeBeatGrid()` (and `BEAT_GRID_URI`), so the
 * location can change in one place.
 *
 * Lyric lines: `audio.lines[]` entries whose id is `lyric-<n>` (`isLyricLine()`,
 * `lyricLineId()`); their times are the lines' own `film_in_s` / `film_out_s`.
 * Ask `isLyricLine()` rather than testing the id, for the same reason.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AudioLine } from '../schema/akuko-project.ts';
import { writeFileAtomic } from '../hosts/local.ts';

// ── the contract ────────────────────────────────────────────────────────

export interface BeatGridSection { label: string; start_s: number; end_s: number }

export interface BeatGrid {
  bpm: number;
  /** Bar starts, seconds from master frame 0, ascending. */
  downbeats_s: number[];
  beats_s?: number[];
  /** In order, not overlapping: intro | verse | chorus | bridge | outro | the person's own label. */
  sections: BeatGridSection[];
  source: 'studio-beat-detect' | 'manual';
}

const Seconds = z.number().nonnegative().finite();
const ascending = (xs: number[]): boolean => xs.every((x, i) => i === 0 || x > xs[i - 1]!);

export const BeatGridSchema = z.object({
  bpm: z.number().positive().finite(),
  downbeats_s: z.array(Seconds).min(1).refine(ascending, 'downbeats_s must be in ascending order, without repeats'),
  beats_s: z.array(Seconds).refine(ascending, 'beats_s must be in ascending order, without repeats').optional(),
  sections: z.array(z.object({
    label: z.string().min(1),
    start_s: Seconds,
    end_s: Seconds,
  }).strict().refine((s) => s.end_s > s.start_s, { message: 'a section must end after it starts', path: ['end_s'] })).min(1)
    .refine((ss) => ss.every((s, i) => i === 0 || s.start_s >= ss[i - 1]!.end_s - 1e-9), 'sections must be in order and must not overlap'),
  source: z.enum(['studio-beat-detect', 'manual']),
}).strict();

export class BeatGridError extends Error {
  override name = 'BeatGridError';
}

/** Parse and check a grid. `durationS` (the master's length) also checks every time lies on the master. */
export function parseBeatGrid(input: unknown, durationS?: number): BeatGrid {
  const r = BeatGridSchema.safeParse(input);
  if (!r.success) throw new BeatGridError(`akuko: the beat grid is not usable:\n- ${r.error.issues.map((i) => `${i.path.join('.') || 'grid'}: ${i.message}`).join('\n- ')}`);
  const g = r.data as BeatGrid;
  if (durationS !== undefined) {
    const late = [...g.downbeats_s, ...(g.beats_s ?? []), ...g.sections.map((s) => s.end_s)].filter((t) => t > durationS + 1e-6);
    if (late.length > 0) throw new BeatGridError(`akuko: the beat grid runs past the end of the master (${durationS} s): ${late.slice(0, 3).join(', ')} s`);
  }
  return g;
}

// ── where it is kept (the one accessor) ─────────────────────────────────

/** The grid's place, relative to the project folder. Change it here only. */
export const BEAT_GRID_URI = 'audio/beat-grid.json';
/** The intake asset that records the grid for review. */
export const BEAT_GRID_ASSET_ID = 'audio-beat-grid';

const gridPath = (projectDir: string): string => join(projectDir, ...BEAT_GRID_URI.split('/'));

/** The project's grid, or undefined when it has none. Throws `BeatGridError` for a broken file. */
export async function readBeatGrid(projectDir: string, durationS?: number): Promise<BeatGrid | undefined> {
  const file = gridPath(projectDir);
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    throw new BeatGridError(`akuko: ${BEAT_GRID_URI} is not valid JSON (${(err as Error).message})`);
  }
  return parseBeatGrid(raw, durationS);
}

export function serializeBeatGrid(g: BeatGrid): string {
  const ordered: BeatGrid = {
    bpm: g.bpm,
    downbeats_s: g.downbeats_s,
    ...(g.beats_s !== undefined && { beats_s: g.beats_s }),
    sections: g.sections.map((s) => ({ label: s.label, start_s: s.start_s, end_s: s.end_s })),
    source: g.source,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** Store the grid. Writes nothing when the file already holds the same grid; returns whether it wrote. */
export async function writeBeatGrid(projectDir: string, g: BeatGrid): Promise<boolean> {
  const text = serializeBeatGrid(parseBeatGrid(g));
  const file = gridPath(projectDir);
  if (existsSync(file) && (await readFile(file, 'utf8')) === text) return false;
  await writeFileAtomic(file, text);
  return true;
}

// ── studio-beat-detect ──────────────────────────────────────────────────

/** What `beat_detect.py` writes (Studio's AudioAnalysis): times in milliseconds. */
export interface BeatDetectOutput {
  bpm: number;
  downbeats: number[];
  beats: number[];
  onsets?: number[];
  source?: unknown;
  analysed_at?: string;
}

const ms = (x: number): number => Math.round(x) / 1000;

/**
 * Map studio-beat-detect's output to a grid. Onsets are not kept (the cut is
 * on bars). Sections: the person's song map, else one section, `song`, over
 * the whole master.
 */
export function fromBeatDetect(a: BeatDetectOutput, o: { durationS: number; sections?: BeatGridSection[] }): BeatGrid {
  const downbeats = [...new Set(a.downbeats.map(ms))].filter((t) => t <= o.durationS).sort((x, y) => x - y);
  const beats = [...new Set(a.beats.map(ms))].filter((t) => t <= o.durationS).sort((x, y) => x - y);
  if (downbeats.length === 0) throw new BeatGridError('akuko: beat detection found no bars in the master. Write the grid by hand (--bpm, --first-bar) instead.');
  return parseBeatGrid({
    bpm: a.bpm,
    downbeats_s: downbeats,
    ...(beats.length > 0 && { beats_s: beats }),
    sections: o.sections ?? [{ label: 'song', start_s: 0, end_s: o.durationS }],
    source: 'studio-beat-detect',
  }, o.durationS);
}

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** A hand-made grid from a steady tempo: bars every `meter` beats from `firstBarS` to the end of the master. */
export function gridFromTempo(o: { bpm: number; durationS: number; firstBarS?: number; meter?: number; sections?: BeatGridSection[] }): BeatGrid {
  const meter = o.meter ?? 4;
  const first = o.firstBarS ?? 0;
  if (!(o.bpm > 0)) throw new BeatGridError('akuko: --bpm must be a positive number.');
  if (!(first >= 0 && first < o.durationS)) throw new BeatGridError('akuko: the first bar must start inside the master.');
  if (!Number.isInteger(meter) || meter < 1) throw new BeatGridError('akuko: --meter must be a whole number of beats per bar.');
  const beat = 60 / o.bpm;
  const beats: number[] = [];
  for (let k = 0; ; k++) {
    const t = r6(first + k * beat);
    if (t >= o.durationS - 1e-6) break;
    beats.push(t);
  }
  return parseBeatGrid({
    bpm: o.bpm,
    downbeats_s: beats.filter((_, i) => i % meter === 0),
    beats_s: beats,
    sections: o.sections ?? [{ label: 'song', start_s: 0, end_s: o.durationS }],
    source: 'manual',
  }, o.durationS);
}

/** Where `beat_detect.py` is: `AKUKO_BEAT_DETECT`, else installed next to this skill, else in the ikenga-pkgs checkout. */
export function beatDetectScript(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    env.AKUKO_BEAT_DETECT,
    resolve(here, '../../studio-beat-detect/beat_detect.py'),
    resolve(here, '../../../../studio-beat-detect/skills/studio-beat-detect/beat_detect.py'),
  ].filter((p): p is string => typeof p === 'string' && p !== '');
  return candidates.find((p) => existsSync(p));
}

export type BeatDetectResult =
  | { ok: true; analysis: BeatDetectOutput }
  | { ok: false; missing: 'script' | 'python' | 'librosa' | 'failed'; message: string };

const MANUAL_HINT = 'Give the grid by hand instead: --bpm <n> [--first-bar <s>] [--meter 4], or --grid <beat-grid.json>.';

/** Run studio-beat-detect over a WAV. Never throws: a missing piece comes back named, with what to do. */
export function runBeatDetect(audio: string, o: { meter?: number; python?: string; script?: string; env?: NodeJS.ProcessEnv } = {}): BeatDetectResult {
  const env = o.env ?? process.env;
  const script = o.script ?? beatDetectScript(env);
  if (!script) return { ok: false, missing: 'script', message: `akuko: studio-beat-detect is not installed (beat_detect.py not found; set AKUKO_BEAT_DETECT to its path). ${MANUAL_HINT}` };
  // On Windows the launcher `py -3` is often the only Python on the PATH.
  const pythons: string[][] = o.python ? [[o.python]] : [
    ...(env.AKUKO_PYTHON ? [[env.AKUKO_PYTHON]] : []), ['python3'], ['python'], ...(process.platform === 'win32' ? [['py', '-3']] : []),
  ];
  for (const [cmd, ...pre] of pythons) {
    const py = [cmd, ...pre].join(' ');
    // `--audio=<path>`: a path that starts with "-" is still read as the path.
    const r = spawnSync(cmd!, [...pre, script, `--audio=${audio}`, `--meter=${o.meter ?? 4}`], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
    if (r.error) continue; // not on PATH: try the next name
    if (r.status === 3 || /No module named ['"]?librosa/.test(r.stderr ?? '')) {
      return { ok: false, missing: 'librosa', message: `akuko: librosa is not installed for ${py} (pip install librosa). ${MANUAL_HINT}` };
    }
    if (r.status !== 0) {
      // A Windows "python3" that only opens the Store exits 9009 with no output: try the next name.
      if (r.status === 9009) continue;
      return { ok: false, missing: 'failed', message: `akuko: beat detection failed (exit ${r.status}): ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' ')}. ${MANUAL_HINT}` };
    }
    try {
      return { ok: true, analysis: JSON.parse(r.stdout) as BeatDetectOutput };
    } catch {
      return { ok: false, missing: 'failed', message: `akuko: beat detection printed something that is not JSON. ${MANUAL_HINT}` };
    }
  }
  return { ok: false, missing: 'python', message: `akuko: no Python found (tried ${pythons.map((p) => p.join(' ')).join(', ')}). ${MANUAL_HINT}` };
}

// ── the song map and the lyrics ─────────────────────────────────────────

/** `m:ss.xx`, `mm:ss.xx` or `h:mm:ss.xx` to seconds; undefined for anything else, including `0:75`. */
export function parseClock(s: string): number | undefined {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/.exec(s.trim());
  if (!m) return undefined;
  if (Number(m[3]) >= 60 || (m[1] !== undefined && Number(m[2]) >= 60)) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const comment = (l: string): boolean => l.trim() === '' || l.trimStart().startsWith('#');

/**
 * A song map: one section per line, its start time and its label
 * (`0:00 intro`, `0:11.07 verse`); each runs to the next start, the last to
 * the end of the master. `#` lines are comments.
 */
export function parseSongMap(text: string, durationS: number): BeatGridSection[] {
  const starts: { t: number; label: string; line: number }[] = [];
  text.replace(/\r\n/g, '\n').split('\n').forEach((l, i) => {
    if (comment(l)) return;
    const m = /^\s*\[?([\d:.]+)\]?\s+(.+?)\s*$/.exec(l);
    const t = m ? parseClock(m[1]!) : undefined;
    if (!m || t === undefined) throw new BeatGridError(`akuko: song map line ${i + 1} is not "<m:ss.xx> <label>": ${l.trim()}`);
    starts.push({ t, label: m[2]!, line: i + 1 });
  });
  if (starts.length === 0) throw new BeatGridError('akuko: the song map has no sections.');
  starts.forEach((s, i) => {
    if (i > 0 && s.t <= starts[i - 1]!.t) throw new BeatGridError(`akuko: song map line ${s.line}: sections must be in time order.`);
    if (s.t >= durationS) throw new BeatGridError(`akuko: song map line ${s.line}: ${s.label} starts after the master ends (${durationS} s).`);
  });
  return starts.map((s, i) => ({ label: s.label, start_s: i === 0 ? 0 : s.t, end_s: starts[i + 1]?.t ?? durationS }));
}

export interface LyricLine { id: string; text: string; in_s: number; out_s: number }

export const LYRIC_LINE_PREFIX = 'lyric-';
export const lyricLineId = (n: number): string => `${LYRIC_LINE_PREFIX}${String(n).padStart(3, '0')}`;
/** Is this `audio.lines[]` entry a lyric line? */
export const isLyricLine = (l: Pick<AudioLine, 'id'>): boolean => new RegExp(`^${LYRIC_LINE_PREFIX}\\d+$`).test(l.id);

/**
 * Timed lyrics: LRC (`[mm:ss.xx]text`, several stamps on one line allowed) or
 * plain text with a time first (`0:11.07 text`). A stamp with no text ends the
 * line before it. A line otherwise ends where the next one starts, at the end
 * of its section, or at the end of the master, whichever comes first. LRC tags
 * (`[ar:…]`, `[ti:…]`) and `#` lines are skipped, except `[offset:<ms>]`,
 * which moves every stamp earlier by that many milliseconds (later when
 * negative), as LRC players do. Word stamps inside a line (`<00:12.30>`) are
 * dropped. Pass the sections as the cut snaps them (`snappedSections`), so no
 * line crosses a scene.
 */
export function parseLyrics(text: string, o: { durationS: number; sections?: BeatGridSection[] }): LyricLine[] {
  const stamps: { t: number; text: string }[] = [];
  const words = (x: string): string => x.replace(/<[\d:.]+>/g, '').replace(/\s+/g, ' ').trim();
  let offsetS = 0;
  text.replace(/\r\n/g, '\n').split('\n').forEach((raw, i) => {
    const l = raw.trim();
    const offset = /^\[offset:\s*([+-]?\d+)\s*\]$/i.exec(l);
    if (offset) { offsetS = Number(offset[1]) / 1000; return; }
    if (comment(l) || /^\[[a-z]+:.*\]$/i.test(l)) return;
    const lrc = /^((?:\[[\d:.]+\])+)(.*)$/.exec(l);
    if (lrc) {
      const text = words(lrc[2]!);
      for (const s of lrc[1]!.match(/\[([\d:.]+)\]/g)!) {
        const t = parseClock(s.slice(1, -1));
        if (t === undefined) throw new BeatGridError(`akuko: lyrics line ${i + 1} has a time that is not m:ss.xx: ${s}`);
        stamps.push({ t, text });
      }
      return;
    }
    const plain = /^([\d:.]+)\s+(.*)$/.exec(l);
    const t = plain ? parseClock(plain[1]!) : undefined;
    if (!plain || t === undefined) throw new BeatGridError(`akuko: lyrics line ${i + 1} has no time (write "[m:ss.xx] words" or "m:ss.xx words"): ${l}`);
    stamps.push({ t, text: words(plain[2]!) });
  });
  for (const st of stamps) st.t = Math.max(0, Math.round((st.t - offsetS) * 1e6) / 1e6);
  stamps.sort((a, b) => a.t - b.t);
  const out: LyricLine[] = [];
  stamps.forEach((s, i) => {
    if (s.text === '') return;
    if (s.t >= o.durationS) throw new BeatGridError(`akuko: the lyric "${s.text}" starts after the master ends (${o.durationS} s).`);
    const sectionEnd = o.sections?.find((x) => s.t >= x.start_s && s.t < x.end_s)?.end_s ?? o.durationS;
    const next = stamps[i + 1]?.t ?? o.durationS;
    const end = Math.min(next, sectionEnd, o.durationS);
    if (end <= s.t) throw new BeatGridError(`akuko: the lyric "${s.text}" has the same time as the next one (${s.t} s).`);
    out.push({ id: lyricLineId(out.length + 1), text: s.text, in_s: s.t, out_s: end });
  });
  return out;
}
