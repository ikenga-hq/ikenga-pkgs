// The beat grid: studio-beat-detect's output mapped to seconds, a grid by hand, the song map, timed lyrics, and the
// one place the grid is kept. A real librosa run is opt-in: AKUKO_LIBROSA=1 (needs python3 + librosa).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BEAT_GRID_URI, BeatGridError, beatDetectScript, fromBeatDetect, gridFromTempo, isLyricLine, lyricLineId, parseBeatGrid, parseClock,
  parseLyrics, parseSongMap, readBeatGrid, runBeatDetect, serializeBeatGrid, writeBeatGrid, type BeatGrid,
} from './beat-grid.ts';
import { clickTrackWav, SONG } from '../fixtures/music-video-synthetic/click.ts';

const FIX = fileURLToPath(new URL('../fixtures/music-video-synthetic/', import.meta.url));
const roots: string[] = [];
const scratch = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'akuko-grid-')); roots.push(d); return d; };
after(async () => { for (const r of roots) await rm(r, { recursive: true, force: true }); });

describe('beat grid: the contract', () => {
  it('the hand-written fixture is a valid grid on the master', () => {
    const g = parseBeatGrid(JSON.parse(readFileSync(join(FIX, 'beat-grid.manual.json'), 'utf8')), SONG.seconds);
    assert.equal(g.source, 'manual');
    assert.equal(g.bpm, 90);
    assert.equal(g.downbeats_s.length, SONG.bars);
    assert.deepEqual(g.sections.map((s) => s.label), ['intro', 'verse', 'chorus', 'bridge', 'outro']);
  });

  it('refuses a grid out of order, overlapping sections, an unknown source or key, and times past the master', () => {
    const ok: BeatGrid = { bpm: 120, downbeats_s: [0, 2, 4], sections: [{ label: 'song', start_s: 0, end_s: 6 }], source: 'manual' };
    assert.doesNotThrow(() => parseBeatGrid(ok, 6));
    assert.throws(() => parseBeatGrid({ ...ok, downbeats_s: [0, 4, 2] }), /ascending/);
    assert.throws(() => parseBeatGrid({ ...ok, sections: [{ label: 'a', start_s: 0, end_s: 4 }, { label: 'b', start_s: 3, end_s: 6 }] }), /overlap/);
    assert.throws(() => parseBeatGrid({ ...ok, source: 'guess' }), BeatGridError);
    assert.throws(() => parseBeatGrid({ ...ok, onsets_s: [] }), /onsets_s/);
    assert.throws(() => parseBeatGrid(ok, 5), /past the end of the master/);
  });
});

describe('beat grid: from studio-beat-detect', () => {
  it('maps milliseconds to seconds, keeps beats, drops onsets, and sorts and de-duplicates', () => {
    const g = fromBeatDetect({ bpm: 128, downbeats: [1875, 0, 3750, 3750], beats: [0, 469, 938, 1406, 1875], onsets: [12, 470] }, { durationS: 10 });
    assert.deepEqual(g.downbeats_s, [0, 1.875, 3.75]);
    assert.deepEqual(g.beats_s, [0, 0.469, 0.938, 1.406, 1.875]);
    assert.equal(g.source, 'studio-beat-detect');
    assert.deepEqual(g.sections, [{ label: 'song', start_s: 0, end_s: 10 }], 'one section when no song map is given');
    assert.equal('onsets_s' in g, false);
  });

  it('takes the person\'s sections, and refuses an analysis with no bars', () => {
    const sections = [{ label: 'verse', start_s: 0, end_s: 4 }, { label: 'chorus', start_s: 4, end_s: 8 }];
    assert.deepEqual(fromBeatDetect({ bpm: 120, downbeats: [0, 2000, 4000, 6000], beats: [] }, { durationS: 8, sections }).sections, sections);
    assert.throws(() => fromBeatDetect({ bpm: 120, downbeats: [], beats: [] }, { durationS: 8 }), /no bars/);
  });

  it('a missing Python comes back named, with the manual way out, and never throws', () => {
    const noPython = runBeatDetect('x.wav', { script: join(FIX, 'click.ts'), python: 'akuko-no-such-python' });
    assert.equal(noPython.ok, false);
    assert.equal((noPython as { missing: string }).missing, 'python');
    assert.match((noPython as { message: string }).message, /--bpm <n>/);
  });

  const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(0)']).status === 0);
  it('a missing librosa comes back named (the detector\'s exit 3), with pip and the manual way out', { skip: python ? false : 'no python on this machine' }, async () => {
    const fake = join(await scratch(), 'beat_detect.py');
    await writeFile(fake, 'import sys\nprint("error: detector \'librosa\' unavailable (No module named \'librosa\').", file=sys.stderr)\nsys.exit(3)\n');
    const r = runBeatDetect('x.wav', { script: fake, python: python! });
    assert.equal(r.ok, false);
    assert.equal((r as { missing: string }).missing, 'librosa');
    assert.match((r as { message: string }).message, /librosa is not installed .*pip install librosa.*--bpm <n>/);
  });

  it('finds beat_detect.py in the ikenga-pkgs checkout without copying it', () => {
    const p = beatDetectScript({});
    assert.ok(p && p.replaceAll('\\', '/').endsWith('studio-beat-detect/skills/studio-beat-detect/beat_detect.py'), String(p));
  });

  const live = process.env.AKUKO_LIBROSA === '1';
  it('runs librosa over the synthetic click track and maps its grid (AKUKO_LIBROSA=1)', { skip: live ? false : 'set AKUKO_LIBROSA=1 to run (needs python3 + librosa)', timeout: 180_000 }, async () => {
    const wav = join(await scratch(), 'click.wav');
    await writeFile(wav, clickTrackWav());
    const r = runBeatDetect(wav);
    assert.ok(r.ok, (r as { message?: string }).message);
    const g = fromBeatDetect((r as { analysis: Parameters<typeof fromBeatDetect>[0] }).analysis, { durationS: SONG.seconds });
    // librosa may report the tempo or its double/half; the bars must still be about 2.667 s apart.
    assert.ok([45, 90, 180].some((b) => Math.abs(g.bpm - b) / b < 0.05), `bpm ${g.bpm}`);
    const beat = 60 / SONG.bpm;
    for (const t of g.beats_s ?? []) {
      const k = Math.round((t - SONG.firstBarS) / beat);
      assert.ok(Math.abs(t - (SONG.firstBarS + k * beat)) < 0.07, `beat at ${t} s is on the click`);
    }
  });
});

describe('beat grid: by hand', () => {
  it('a steady tempo from the first bar to the end of the master', () => {
    const g = gridFromTempo({ bpm: 120, durationS: 9, firstBarS: 0.5 });
    assert.deepEqual(g.downbeats_s, [0.5, 2.5, 4.5, 6.5, 8.5]);
    assert.equal(g.beats_s!.length, 17);
    assert.equal(g.source, 'manual');
    assert.throws(() => gridFromTempo({ bpm: 0, durationS: 9 }), /positive/);
    assert.throws(() => gridFromTempo({ bpm: 120, durationS: 9, firstBarS: 9 }), /inside the master/);
  });
});

describe('song map and lyrics', () => {
  const map = readFileSync(join(FIX, 'song-map.txt'), 'utf8');
  const sections = parseSongMap(map, SONG.seconds);

  it('reads clock times', () => {
    assert.equal(parseClock('0:11.07'), 11.07);
    assert.equal(parseClock('01:04.40'), 64.4);
    assert.equal(parseClock('1:00:00.5'), 3600.5);
    assert.equal(parseClock('eleven'), undefined);
    assert.equal(parseClock('0:75'), undefined, 'seconds past 59 are not a time');
    assert.equal(parseClock('1:75:00'), undefined, 'nor minutes past 59 after an hour');
  });

  it('a song map: each section runs to the next, the first from 0, the last to the end', () => {
    assert.deepEqual(sections.map((s) => [s.label, s.start_s, s.end_s]), [
      ['intro', 0, 11.07], ['verse', 11.07, 32.4], ['chorus', 32.4, 53.73], ['bridge', 53.73, 64.4], ['outro', 64.4, 76],
    ]);
    assert.throws(() => parseSongMap('0:10 a\n0:05 b', 76), /time order/);
    assert.throws(() => parseSongMap('soon verse', 76), /not "<m:ss.xx> <label>"/);
    assert.throws(() => parseSongMap('2:00 coda', 76), /after the master ends/);
  });

  it('LRC lyrics: an empty stamp ends a line, a line never runs past its section, tags and comments are skipped', () => {
    const lines = parseLyrics(readFileSync(join(FIX, 'lyrics.lrc'), 'utf8'), { durationS: SONG.seconds, sections });
    assert.equal(lines.length, 10);
    assert.deepEqual(lines[0], { id: 'lyric-001', text: 'Synthetic verse line one', in_s: 11.2, out_s: 16.5 });
    assert.equal(lines[3]!.out_s, 31, 'the empty stamp ends the last verse line');
    assert.equal(lines[7]!.out_s, 52.8);
    assert.deepEqual([lines[9]!.in_s, lines[9]!.out_s], [59.3, 64.4], 'the last line ends with its section, not the song');
    assert.ok(lines.every((l, i) => l.id === lyricLineId(i + 1) && isLyricLine(l)));
  });

  it('plain text with times, and several LRC stamps on one line', () => {
    const plain = parseLyrics('0:01.00 first\n0:03.50 second\n', { durationS: 6 });
    assert.deepEqual(plain.map((l) => [l.text, l.in_s, l.out_s]), [['first', 1, 3.5], ['second', 3.5, 6]]);
    const repeat = parseLyrics('[00:01.00][00:04.00]again\n[00:02.00]', { durationS: 6 });
    assert.deepEqual(repeat.map((l) => [l.text, l.in_s, l.out_s]), [['again', 1, 2], ['again', 4, 6]]);
    assert.throws(() => parseLyrics('no time here', { durationS: 6 }), /has no time/);
    assert.equal(isLyricLine({ id: 'L01' }), false, 'a dialogue line is not a lyric line');
    assert.throws(() => parseLyrics('[0:75]too late', { durationS: 90 }), /not m:ss\.xx/);
  });

  it('LRC [offset:] moves every stamp, and word stamps inside a line are dropped', () => {
    const shifted = parseLyrics('[ti:Song]\n[offset:500]\n[00:01.00]first\n[00:03.50]second\n', { durationS: 6 });
    assert.deepEqual(shifted.map((l) => [l.text, l.in_s, l.out_s]), [['first', 0.5, 3], ['second', 3, 6]]);
    const later = parseLyrics('[offset:-250]\n[00:01.00]first', { durationS: 6 });
    assert.equal(later[0]!.in_s, 1.25);
    const words = parseLyrics('[00:12.00]<00:12.00>Hold <00:12.30>on <00:12.90>tight', { durationS: 20 });
    assert.equal(words[0]!.text, 'Hold on tight');
  });
});

describe('beat grid: the one place it is kept', () => {
  it('writes audio/beat-grid.json beside akuko.json, reads it back, and does not rewrite an unchanged grid', async () => {
    const dir = await scratch();
    assert.equal(await readBeatGrid(dir), undefined);
    const g = gridFromTempo({ bpm: 100, durationS: 12 });
    assert.equal(await writeBeatGrid(dir, g), true);
    const file = join(dir, ...BEAT_GRID_URI.split('/'));
    assert.ok(existsSync(file));
    const stamp = statSync(file).mtimeMs;
    assert.deepEqual(await readBeatGrid(dir, 12), g);
    assert.equal(await writeBeatGrid(dir, g), false, 'the same grid again writes nothing');
    assert.equal(statSync(file).mtimeMs, stamp);
    assert.equal(readFileSync(file, 'utf8'), serializeBeatGrid(g));
    await writeFile(file, '{ not json');
    await assert.rejects(readBeatGrid(dir), /not valid JSON/);
  });
});
