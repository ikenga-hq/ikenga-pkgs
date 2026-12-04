/**
 * A synthetic music video on the master clock, for the rough cut's tests: every id, name and time is invented.
 *
 * A 3-minute master at 23.976 fps (start 00:59:50:00), 7 sections as scenes, shots on a 2 s bar grid with a 0.37 s
 * pickup and lengths that do not land on whole frames. It is built to catch any disagreement between the rough cut
 * and the export about where things sit:
 *
 *   - clips longer and shorter than their slot (the export leaves a gap after a short one; the rough cut holds);
 *   - lip-syncs with a recorded span inside their slot, the key frame held around them with the shot's move;
 *   - a title card overlapping the first shot, a part card INSIDE a shot (it splits the shot), a pending card;
 *     video end credits running over the last shots;
 *   - two shots that overlap, a shot with no film time, a row removed from the sheet over a live shot, a shot that
 *     runs past the end of the master, shots with nothing approved, small gaps between sections.
 *
 * `media: 'stub'` writes tiny placeholder files (a PNG, mp4 headers, a silent WAV): enough to plan and export.
 * `media: 'ffmpeg'` makes real, playable media with ffmpeg (for a timed render).
 */

import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG_BYTES } from '../../providers/gemini-image/__fixtures__/mock-net.ts';
import { AkukoProjectSchema, type AkukoProject } from '../../schema/akuko-project.ts';
import { miniMp4, silentWav } from '../../handoff/__fixtures__/project.ts';

export interface MusicVideo { project: AkukoProject; dir: string }

const NOW = '2026-12-01T10:00:00Z';
const SECTIONS = ['intro', 'verse-1', 'chorus-1', 'verse-2', 'chorus-2', 'bridge', 'outro'];
const BARS = [1, 2, 0.75, 1.5, 1.25, 3];
/** 7 % longer every fifth shot: lengths that land between frames at 23.976. */
const stretch = (i: number): number => (i % 5 === 0 ? 1.0417 : 1);
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

export interface MusicVideoOptions {
  media?: 'stub' | 'ffmpeg';
  /** Master length in seconds (default 180). */
  seconds?: number;
}

export async function buildMusicVideo(root: string, o: MusicVideoOptions = {}): Promise<MusicVideo> {
  const seconds = o.seconds ?? 180;
  const dir = join(root, 'mv');
  const real = o.media === 'ffmpeg';
  const put = async (uri: string, data: Uint8Array): Promise<void> => {
    const p = join(dir, ...uri.split('/'));
    await mkdir(join(p, '..'), { recursive: true });
    await writeFile(p, data);
  };
  const ff = async (uri: string, args: string[]): Promise<void> => {
    const p = join(dir, ...uri.split('/'));
    await mkdir(join(p, '..'), { recursive: true });
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, p]);
    if (r.status !== 0) throw new Error(`ffmpeg could not make ${uri}: ${String(r.stderr)}`);
  };
  const png = async (uri: string, n: number): Promise<void> => {
    if (!real) return put(uri, PNG_BYTES);
    const hue = (n * 47) % 360;
    return ff(uri, ['-f', 'lavfi', '-i', `color=c=0x${hslHex(hue)}:s=1920x1080`, '-vf', `drawgrid=w=160:h=160:t=2:c=white@0.5`, '-frames:v', '1']);
  };
  const mp4 = async (uri: string, len: number): Promise<void> => {
    if (!real) return put(uri, miniMp4(len));
    return ff(uri, ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=24000/1001:d=${len}`, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast']);
  };

  if (real) await ff('audio/master.wav', ['-f', 'lavfi', '-i', `sine=frequency=110:duration=${seconds}`, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le']);
  else await put('audio/master.wav', silentWav(seconds, 8000));

  const scenes = SECTIONS.map((s, i) => ({ id: `S${String(i + 1).padStart(2, '0')}`, heading: s, part: `P${i < 3 ? 1 : i < 5 ? 2 : 3}` }));
  const shots: Record<string, unknown>[] = [];
  const assets: Record<string, unknown>[] = [];
  const approved = (id: string, kind: string, stage: string, tags: string[], uri: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id, kind, stage, status: 'approved', tags, comments: [], updated_at: NOW, file: { uri, mime: uri.endsWith('.png') ? 'image/png' : 'video/mp4' }, ...extra,
  });

  // Shots on the bar grid, section by section, until the music runs out.
  let t = 0.37;
  let i = 0;
  const end = seconds - 6;
  for (let sc = 0; sc < scenes.length && t < end; sc++) {
    const perScene = Math.ceil(36 / scenes.length);
    for (let k = 0; k < perScene && t < end; k++, i++) {
      const len = r4(2 * BARS[i % BARS.length]! * stretch(i));
      const id = `${scenes[sc]!.id}-${String((k + 1) * 10).padStart(3, '0')}`;
      const film = { in_s: r4(t), out_s: r4(Math.min(t + len, seconds)) };
      const lip = i % 9 === 4;
      const move = i % 4 === 1 || lip ? { from_scale: 1, to_scale: 1.12, x: -30, y: -12, ease: 'ease-in-out' } : undefined;
      shots.push({ id, stage: 'breakdown', status: 'approved', scene: scenes[sc]!.id, part: scenes[sc]!.part, source: { kind: 'sheet', id, row: i + 2 }, film, treatment: lip ? 'lipsync' : i % 3 === 0 ? 'video' : 'still', ...(move ? { move } : {}) });
      // Key frames: approved on most; one still in review, one never made.
      if (i % 11 !== 7) {
        const kf = `board/keyframes/${id}.png`;
        await png(kf, i);
        assets.push(i % 13 === 6
          ? { id: `${id}_keyframe`, kind: 'keyframe', stage: 'keyframes', status: 'pending-review', owner: id, tags: ['keyframe'], comments: [], file: { uri: kf, mime: 'image/png' } }
          : approved(`${id}_keyframe`, 'keyframe', 'keyframes', ['keyframe'], kf, { owner: id }));
      }
      // Clips on every third shot: some longer than the slot, some 0.5 s short.
      if (i % 3 === 0) {
        const clipLen = r4(i % 2 === 0 ? len + 1.2 : Math.max(0.5, len - 0.5));
        const uri = `motion/${id}/${id}_clip.mp4`;
        await mp4(uri, clipLen);
        assets.push(approved(`${id}_clip`, 'clip', 'motion', ['clip'], uri, { owner: id }));
      }
      // Lip-syncs with the span they were made for, inside the slot.
      if (lip) {
        const span = { in_s: r4(film.in_s + 0.4), out_s: r4(film.in_s + 0.4 + Math.min(1.5, len - 0.6)) };
        const uri = `motion/${id}/${id}_lipsync.mp4`;
        await mp4(uri, r4(span.out_s - span.in_s));
        assets.push(approved(`${id}_lipsync`, 'lipsync', 'motion', ['lipsync'], uri, { owner: id, film: span }));
      }
      t += len + (k === perScene - 1 ? 0.21 : 0);
    }
  }

  // Edge cases on the shot list.
  const at = (id: string) => shots.find((s) => s.id === id)! as { film: { in_s: number; out_s: number } };
  const second = shots[1]!.id as string;
  // Overlaps the shot before it by 0.3 s (a sheet typo): the earlier one is cut where it starts.
  (shots[6] as { film: { in_s: number } }).film.in_s = r4((shots[5] as { film: { out_s: number } }).film.out_s - 0.3);
  shots.push({ id: 'S99-010', stage: 'breakdown', status: 'approved', scene: 'S07', source: { kind: 'sheet', id: 'S99-010', row: 90 }, treatment: 'still' }); // no film time
  shots.push({ id: 'S99-020', stage: 'breakdown', status: 'approved', scene: 'S03', source: { kind: 'sheet', id: 'S99-020', row: 91, removed_at: '2026-11-30T09:00:00Z' }, film: { ...at(second).film }, treatment: 'still' });
  await png('board/keyframes/S99-020.png', 99);
  assets.push(approved('S99-020_keyframe', 'keyframe', 'keyframes', ['keyframe'], 'board/keyframes/S99-020.png', { owner: 'S99-020' }));
  const last = shots.filter((s) => (s as { film?: unknown }).film && !(s as { source: { removed_at?: string } }).source.removed_at).at(-1) as { film: { out_s: number } };
  last.film.out_s = seconds + 2; // past the end of the master

  // Cards: a title over the first shot's start, a part card inside a shot, a pending one, video end credits.
  const inside = at(shots[14]!.id as string).film;
  await png('cut/cards/card_T-001.png', 200);
  await png('cut/cards/card_P2-001.png', 201);
  await png('cut/cards/card_P3-001.png', 202);
  await mp4('cut/cards/card_C-001.mp4', 4.5);
  assets.push(approved('card_T-001', 'card', 'export', [], 'cut/cards/card_T-001.png', { name: 'Title', film: { in_s: 0, out_s: 1.2 }, source: { kind: 'sheet', id: 'T-001', row: 1 } }));
  assets.push(approved('card_P2-001', 'card', 'export', [], 'cut/cards/card_P2-001.png', { name: 'Part 2', film: { in_s: r4(inside.in_s + 0.5), out_s: r4(inside.in_s + 1.3) }, source: { kind: 'sheet', id: 'P2-001', row: 40 } }));
  assets.push({ id: 'card_P3-001', kind: 'card', stage: 'export', status: 'pending-review', tags: [], comments: [], name: 'Part 3', film: { in_s: 120, out_s: 121 }, source: { kind: 'sheet', id: 'P3-001', row: 70 }, file: { uri: 'cut/cards/card_P3-001.png', mime: 'image/png' } });
  assets.push(approved('card_C-001', 'card', 'export', [], 'cut/cards/card_C-001.mp4', { name: 'Credits', film: { in_s: seconds - 5, out_s: seconds }, source: { kind: 'sheet', id: 'C-001', row: 99 } }));

  const raw = {
    format: 'akuko',
    schema_version: 1,
    project: { slug: 'synthetic-music-video', title: 'Synthetic Music Video', profile: 'film', fps: '23.976', created_at: NOW },
    scenes,
    shots,
    bible: {},
    assets,
    audio: { master: { uri: 'audio/master.wav', duration_s: seconds, sample_rate: real ? 48000 : 8000, start_tc: '00:59:50:00' } },
  };
  const project = AkukoProjectSchema.parse(raw);
  await writeFile(join(dir, 'akuko.json'), `${JSON.stringify(project, null, 2)}\n`);
  return { project, dir };
}

/** A mid-bright colour for a hue, as RRGGBB. */
function hslHex(h: number): string {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return 0.5 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
