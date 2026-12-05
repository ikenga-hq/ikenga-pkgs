// The music-video profile: the song is the spine. Sections become scenes, bars become shots (never longer than a
// model clip), lyric lines carry their times, the master audio is the clock. Tested here: the cut plan, the
// breakdown and its idempotent re-run, the CLI over a project folder, and the synthetic song end to end
// (intake -> breakdown -> rough cut -> Resolve handoff), with the rough cut and the FCPXML on the same frames.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AkukoProjectSchema, type AkukoProject } from '../schema/akuko-project.ts';
import { checkIntegrity } from '../schema/integrity.ts';
import { createLocalHost } from '../hosts/local.ts';
import { gridFromTempo, isLyricLine, parseBeatGrid, parseLyrics, readBeatGrid, serializeBeatGrid, type BeatGrid } from '../audio/beat-grid.ts';
import { clickTrackWav, SONG } from '../fixtures/music-video-synthetic/click.ts';
import { PNG_BYTES } from '../providers/gemini-image/__fixtures__/mock-net.ts';
import { parseXml, type XmlNode } from '../handoff/__fixtures__/xml.ts';
import { localPath, writeExport } from '../handoff/write.ts';
import { parseFcpTime } from '../handoff/timecode.ts';
import { planCut, run as assemble } from '../assemble/cli.ts';
import { ROUGHCUT_ID, type RoughPlan, type RoughRunner } from '../assemble/rough.ts';
import { run } from './cli.ts';
import { createProject } from './intake.ts';
import { hasErrors, lintShots } from './lint.ts';
import { applySongBreakdown, completeSongIntake, lintSong, planSong, songProfile, songShotKind, SONG_SHOT_ID } from './song.ts';

const FIX = fileURLToPath(new URL('../fixtures/music-video-synthetic/', import.meta.url));
const roots: string[] = [];
const scratch = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'akuko-song-')); roots.push(d); return d; };
after(async () => { for (const r of roots) await rm(r, { recursive: true, force: true }); });
const T0 = () => new Date('2026-12-01T10:00:00Z');
const EPS = 1e-6;
const manualGrid = (): BeatGrid => parseBeatGrid(JSON.parse(readFileSync(join(FIX, 'beat-grid.manual.json'), 'utf8')), SONG.seconds);
const proposal = (): unknown => JSON.parse(readFileSync(join(FIX, 'proposal.json'), 'utf8'));
const MAX = songProfile().shot_seconds.max;

/** Every shot boundary is a bar start (or 0, or the end of the master), and no shot is longer than a clip. */
function assertOnBars(shots: { id: string; in_s: number; out_s: number }[], grid: BeatGrid, end: number): void {
  const marks = [0, ...grid.downbeats_s, end];
  for (const s of shots) {
    assert.ok(marks.some((m) => Math.abs(m - s.in_s) <= EPS), `${s.id} starts on a bar (${s.in_s})`);
    assert.ok(marks.some((m) => Math.abs(m - s.out_s) <= EPS), `${s.id} ends on a bar (${s.out_s})`);
    assert.ok(s.out_s - s.in_s <= MAX + EPS, `${s.id} is within the ${MAX} s clip limit (${s.out_s - s.in_s})`);
  }
}

describe('music-video profile: the profile file', () => {
  it('has the film\'s stages, the clip limit, s<N>_b<M> ids, and a 16:9 master with a planned 9:16 reframe', () => {
    const mv = JSON.parse(readFileSync(fileURLToPath(new URL('../profiles/music-video/profile.json', import.meta.url)), 'utf8'));
    const film = JSON.parse(readFileSync(fileURLToPath(new URL('../profiles/film/profile.json', import.meta.url)), 'utf8'));
    assert.deepEqual(mv.stages, film.stages, 'zero new stages');
    assert.equal(mv.defaults.shot_seconds.max, film.defaults.shot_seconds.max, 'the same model clip limit');
    assert.equal(mv.defaults.shot_id_pattern, 's<N>_b<M>');
    assert.deepEqual(mv.defaults.bars_per_shot.allowed, [1, 2, 4]);
    assert.deepEqual(mv.deliveries.map((d: { aspect_ratio: string; status: string }) => [d.aspect_ratio, d.status]), [['16:9', 'built'], ['9:16', 'planned']]);
  });
});

describe('music-video profile: cutting the song', () => {
  it('sections become scenes; shots start and end on bars and fit a clip; four bars at 90 bpm are halved', () => {
    const g = manualGrid();
    const plan = planSong(g, SONG.seconds, { maxS: MAX, barsPerShot: () => 4 });
    assert.deepEqual(plan.map((s) => s.label), ['intro', 'verse', 'chorus', 'bridge', 'outro']);
    const shots = plan.flatMap((s) => s.shots);
    assertOnBars(shots, g, SONG.seconds);
    assert.ok(shots.every((s) => SONG_SHOT_ID.test(s.id)));
    assert.deepEqual(plan[1]!.shots.map((s) => s.bars), [[5, 6], [7, 8], [9, 10], [11, 12]], 'four bars (10.67 s) do not fit a 10 s clip: two and two');
    // The 0.4 s pickup joins the first bar; the shots cover the master without a gap.
    assert.equal(shots[0]!.in_s, 0);
    shots.forEach((s, i) => { if (i > 0) assert.ok(Math.abs(s.in_s - shots[i - 1]!.out_s) <= EPS, `${s.id} follows on`); });
    assert.equal(shots.at(-1)!.out_s, SONG.seconds);
  });

  it('a section start between bars is snapped to the nearest bar', () => {
    const g = gridFromTempo({ bpm: 120, durationS: 16, sections: [{ label: 'a', start_s: 0, end_s: 6.9 }, { label: 'b', start_s: 6.9, end_s: 16 }] });
    const plan = planSong(g, 16, { maxS: 10 });
    assert.equal(plan[1]!.start_s, 6);
    assert.equal(plan[0]!.end_s, 6);
    assertOnBars(plan.flatMap((s) => s.shots), g, 16);
  });

  it('one bar longer than a clip (a very slow song) is cut on its beats', () => {
    const g = gridFromTempo({ bpm: 20, durationS: 24, meter: 4 }); // a bar is 12 s, a beat 3 s
    const plan = planSong(g, 24, { maxS: 10, barsPerShot: () => 1 });
    const shots = plan[0]!.shots;
    assert.deepEqual(shots.map((s) => [s.id, s.in_s, s.out_s]), [['s1_b1', 0, 6], ['s1_b1A', 6, 12], ['s1_b2', 12, 18], ['s1_b2A', 18, 24]], 'at the beat nearest an even split: no sliver pieces');
    assert.ok(shots.every((s) => s.split));
  });

  it('a short tail after the last bar joins it; a section shorter than a bar is refused', () => {
    const g = gridFromTempo({ bpm: 120, durationS: 8.5 }); // bars at 0, 2, 4, 6, 8: the last is 0.5 s
    const shots = planSong(g, 8.5, { maxS: 10, barsPerShot: () => 1 }).flatMap((s) => s.shots);
    assert.deepEqual(shots.map((s) => [s.id, s.in_s, s.out_s]), [['s1_b1', 0, 2], ['s1_b2', 2, 4], ['s1_b3', 4, 6], ['s1_b4', 6, 8.5]]);
    const tiny = gridFromTempo({ bpm: 120, durationS: 8, sections: [{ label: 'a', start_s: 0, end_s: 3.9 }, { label: 'b', start_s: 3.9, end_s: 4.4 }, { label: 'c', start_s: 4.4, end_s: 8 }] });
    assert.throws(() => planSong(tiny, 8, { maxS: 10 }), /section 2 \(b\) is shorter than a bar/);
  });

  it('is deterministic: the same grid gives the same cuts', () => {
    const g = manualGrid();
    assert.deepEqual(planSong(g, SONG.seconds, { maxS: MAX }), planSong(structuredClone(g), SONG.seconds, { maxS: MAX }));
  });
});

/** A song project as breakdown finds it: intake recorded with the fixture's lyrics, and approved by a person. */
function readyProject(): { project: AkukoProject; grid: BeatGrid } {
  const grid = manualGrid();
  const lines = readFileSync(join(FIX, 'lyrics.lrc'), 'utf8');
  const lyrics = parseLyricsFor(lines, grid);
  const p = completeSongIntake(createProject({ title: 'Synthetic Song', profile: 'music-video', now: T0 }), {
    master: { uri: 'audio/master.wav', duration_s: SONG.seconds, sample_rate: 22050, start_tc: '00:00:00:00' },
    grid, lyrics, lyricsUri: 'script/lyrics.lrc', now: T0,
  });
  p.stages.intake = { state: 'approved' };
  p.stages.breakdown = { state: 'not-started' };
  for (const a of p.assets) a.status = 'approved';
  return { project: AkukoProjectSchema.parse(p), grid };
}
const parseLyricsFor = (text: string, grid: BeatGrid) => parseLyrics(text, { durationS: SONG.seconds, sections: grid.sections });

describe('music-video profile: the breakdown', () => {
  it('writes sections as scenes and shots on bars with their film time, all waiting for review', () => {
    const { project, grid } = readyProject();
    const r = applySongBreakdown(project, grid, proposal(), { now: T0 });
    assert.equal(r.skipped, false);
    assert.equal(hasErrors(r.lint), false, JSON.stringify(r.lint));
    const p = r.project;
    assert.deepEqual(p.scenes.map((s) => [s.id, s.heading]), [['s1', 'intro'], ['s2', 'verse'], ['s3', 'chorus'], ['s4', 'bridge'], ['s5', 'outro']]);
    assert.equal(p.project.profile, 'music-video');
    assertOnBars(p.shots.map((s) => ({ id: s.id, ...s.film! })), grid, SONG.seconds);
    assert.ok(p.shots.every((s) => s.status === 'pending-review' && s.stage === 'breakdown' && Math.abs(s.duration_s! - (s.film!.out_s - s.film!.in_s)) < EPS));
    assert.equal(p.shots.filter((s) => s.scene === 's3').length, 8, 'the chorus is cut on every bar (bars_per_shot 1)');
    assert.equal(p.stages.breakdown.state, 'in-review');
    assert.deepEqual(checkIntegrity(p), []);
  });

  it('lyric lines keep their times and belong to the shot they start in; sung shots are performances', () => {
    const { project, grid } = readyProject();
    const p = applySongBreakdown(project, grid, proposal(), { now: T0 }).project;
    const lyric = (p.audio.lines ?? []).filter(isLyricLine);
    assert.equal(lyric.length, 10);
    assert.ok(lyric.every((l) => l.film_out_s > l.film_in_s && l.kind === 'spoken' && l.text));
    for (const l of lyric) {
      const owners = p.shots.filter((s) => s.lines?.some((x) => x.id === l.id));
      assert.equal(owners.length, 1, `${l.id} belongs to one shot`);
      assert.ok(l.film_in_s >= owners[0]!.film!.in_s && l.film_in_s < owners[0]!.film!.out_s, `${l.id} starts in ${owners[0]!.id}`);
    }
    const first = p.shots.find((s) => s.id === 's2_b5')!;
    assert.deepEqual([first.shot_type, first.camera_move, songShotKind(first)], ['cu', 'push-in', 'performance'], 'a per-shot override, and the default kind for a sung shot');
    assert.match(first.action!, /Synthetic verse line one/);
    assert.equal(songShotKind(p.shots.find((s) => s.id === 's1_b1')!), 'texture');
    assert.equal(songShotKind(p.shots.find((s) => s.id === 's4_b21')!), 'narrative');
    assert.deepEqual(first.refs, ['char_singer', 'loc_rooftop-set', 'style_dusk-neon']);
  });

  it('re-running changes nothing, and the same input always gives the same breakdown', () => {
    const { project, grid } = readyProject();
    const once = applySongBreakdown(project, grid, proposal(), { now: T0 });
    const again = applySongBreakdown(once.project, grid, proposal(), { now: () => new Date('2026-12-02T00:00:00Z') });
    assert.equal(again.skipped, true);
    assert.deepEqual(again.project, once.project);
    assert.deepEqual(applySongBreakdown(project, grid, proposal(), { now: T0 }).project, once.project);
  });

  it('refuses a locked stage, an unknown shot id or name, and a project with no master', () => {
    const { project, grid } = readyProject();
    assert.throws(() => applySongBreakdown({ ...project, stages: { ...project.stages, breakdown: { state: 'locked' } } }, grid, {}), /locked/);
    assert.throws(() => applySongBreakdown(project, grid, { shots: [{ id: 's9_b1' }] }), /no shot s9_b1/);
    assert.throws(() => applySongBreakdown(project, grid, { sections: [{ n: 2, characters: ['Nobody'] }] }), /"Nobody" is not in the checklist/);
    assert.throws(() => applySongBreakdown(project, grid, { sections: [{ n: 2, bars_per_shot: 3 }] }), /bars_per_shot/);
    const noMaster = structuredClone(project);
    delete noMaster.audio.master;
    assert.throws(() => applySongBreakdown(noMaster, grid, {}), /no master audio/);
  });

  it('intake back in review locks breakdown again, and the breakdown waits for intake to be approved', () => {
    const { project, grid } = readyProject();
    assert.equal(project.stages.breakdown.state, 'not-started');
    const moved = { ...grid, downbeats_s: grid.downbeats_s.map((t, i) => (i === 0 ? t : t + 0.01)) };
    const again = completeSongIntake(project, {
      master: project.audio.master!, grid: moved, lyrics: parseLyricsFor(readFileSync(join(FIX, 'lyrics.lrc'), 'utf8'), grid), lyricsUri: 'script/lyrics.lrc', now: T0,
    });
    const asset = again.assets.find((a) => a.id === 'audio-beat-grid')!;
    assert.equal(asset.status, 'pending-review', 'a changed grid goes back to review');
    assert.match(asset.comments.at(-1)!.text, /beat grid changed/);
    assert.equal(again.stages.intake.state, 'in-review');
    assert.equal(again.stages.breakdown.state, 'locked', 'breakdown locks again');
    assert.throws(() => applySongBreakdown(again, moved, {}), /intake must be approved first/);
    const open = { ...again, stages: { ...again.stages, breakdown: { state: 'not-started' as const } } };
    assert.throws(() => applySongBreakdown(open, moved, {}), /intake must be approved first/, 'even when the breakdown stage was left open');
  });

  it('song intake refuses a film project and a project that already has scenes', () => {
    const { grid } = readyProject();
    const song = {
      master: { uri: 'audio/master.wav', duration_s: SONG.seconds, sample_rate: 22050, start_tc: '00:00:00:00' }, grid,
      lyrics: parseLyricsFor(readFileSync(join(FIX, 'lyrics.lrc'), 'utf8'), grid), lyricsUri: 'script/lyrics.lrc', now: T0,
    };
    const film = createProject({ title: 'A Film', now: T0 });
    film.script.screenplay = 'script/screenplay.fountain';
    assert.throws(() => completeSongIntake(film, song), /not a music video; start one with `new --profile music-video`/);
    assert.equal(film.script.screenplay, 'script/screenplay.fountain', 'the film is left as it was');
    const withScenes = createProject({ title: 'Synthetic Song', profile: 'music-video', now: T0 });
    withScenes.scenes = [{ id: 's1', heading: 'intro' }];
    assert.throws(() => completeSongIntake(withScenes, song), /already has a breakdown/);
  });

  it('lint: song shots keep the clip limit but not the 5 s floor or the sc<N>_sh<M> id; film lint is unchanged', () => {
    const { project, grid } = readyProject();
    const p = applySongBreakdown(project, grid, {}, { now: T0 }).project;
    assert.deepEqual(lintShots(p).filter((i) => ['duration-short', 'id-not-canonical'].includes(i.rule)), []);
    const film = structuredClone(p);
    film.project.profile = 'film';
    assert.ok(lintShots(film).some((i) => i.rule === 'id-not-canonical'), 'the same shots in a film still warn');
    const long = structuredClone(p);
    long.shots[0]!.duration_s = 11;
    assert.ok(lintShots(long).some((i) => i.rule === 'duration-too-long' && i.severity === 'error'));
    // Shorter than one beat (0.67 s at 90 bpm): a warning; a piece of a long bar with no beats in the grid: no off-bar.
    const tiny = structuredClone(p);
    tiny.shots[0]!.film = { ...tiny.shots[0]!.film!, in_s: 0, out_s: 0.5 };
    assert.ok(lintSong(tiny, grid).some((i) => i.shot === tiny.shots[0]!.id && i.rule === 'duration-short' && i.severity === 'warning'));
    assert.ok(!lintSong(p, grid).some((i) => i.rule === 'duration-short'), 'no bar shot is shorter than a beat');
    const slow = gridFromTempo({ bpm: 20, durationS: 24 });
    const even = structuredClone(p);
    even.shots = [{ ...p.shots[0]!, id: 's1_b1A', film: { ...p.shots[0]!.film!, in_s: 5, out_s: 12 } }];
    assert.ok(!lintSong(even, { ...slow, beats_s: undefined } as BeatGrid).some((i) => i.rule === 'off-bar'));
    assert.ok(lintSong(even, slow).some((i) => i.rule === 'off-bar'), 'with beats in the grid, a piece must start on one');
  });
});

// ── the CLI over a folder, and the song end to end ───────────────────────

function fakeRun(): RoughRunner {
  return async (_cmd, args) => {
    const last = args[args.length - 1]!;
    if (last.endsWith('.mp4')) await writeFile(last, 'fake');
    return args.includes('ebur128=framelog=quiet') ? '  Integrated loudness:\n    I:         -16.3 LUFS\n' : '';
  };
}

/** A project folder with the click track, the lyrics and the song map, ready for `intake --route song`. */
async function songFolder(): Promise<{ dir: string; cli: (...a: string[]) => ReturnType<typeof run>; state: () => Promise<AkukoProject> }> {
  const dir = join(await scratch(), 'synthetic-song');
  await mkdir(join(dir, 'audio'), { recursive: true });
  await mkdir(join(dir, 'script'), { recursive: true });
  await writeFile(join(dir, 'audio', 'master.wav'), clickTrackWav({ sampleRate: 8000 }));
  await copyFile(join(FIX, 'lyrics.lrc'), join(dir, 'script', 'lyrics.lrc'));
  const cli = (...a: string[]) => run([a[0]!, '--project', dir, ...a.slice(1)], T0);
  return { dir, cli, state: () => createLocalHost({ projectDir: dir }).readState() };
}

describe('music-video profile: the CLI', () => {
  it('new -> intake --route song (hand-written grid) -> plan -> apply -> lint; a second intake and apply change nothing', async () => {
    const { dir, cli, state } = await songFolder();
    assert.equal((await cli('new', '--title', 'Synthetic Song', '--profile', 'music-video')).code, 0);
    const intake = await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--song-map', join(FIX, 'song-map.txt'), '--grid', join(FIX, 'beat-grid.manual.json'));
    assert.equal(intake.code, 0, intake.out);
    assert.match(intake.out, /90 bpm, 28 bars, 5 sections \(intro, verse, chorus, bridge, outro\); 10 lyric lines/);
    let p = await state();
    assert.equal(p.project.profile, 'music-video');
    assert.equal(p.audio.master!.uri, 'audio/master.wav');
    assert.equal(p.audio.master!.duration_s, SONG.seconds);
    assert.deepEqual(p.assets.map((a) => [a.id, a.status, a.file?.uri]), [['script-source', 'pending-review', 'script/lyrics.lrc'], ['audio-beat-grid', 'pending-review', 'audio/beat-grid.json']]);
    assert.deepEqual((await readBeatGrid(dir))!.downbeats_s, manualGrid().downbeats_s, 'the grid is kept beside akuko.json');
    const before = readFileSync(join(dir, 'akuko.json'), 'utf8');
    assert.equal((await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--song-map', join(FIX, 'song-map.txt'), '--grid', join(FIX, 'beat-grid.manual.json'))).code, 0);
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), before, 'the same intake again changes nothing');

    assert.equal((await cli('apply')).code, 1, 'breakdown is locked until a person approves intake');
    p = await state();
    p.stages.intake = { state: 'approved' };
    p.stages.breakdown = { state: 'not-started' };
    for (const a of p.assets) a.status = 'approved';
    await createLocalHost({ projectDir: dir }).writeState(p);

    const proposalFile = join(dir, '..', 'proposal.json');
    await copyFile(join(FIX, 'proposal.json'), proposalFile);
    const plan = await cli('plan', '--proposal', proposalFile);
    assert.equal(plan.code, 0, plan.out);
    assert.match(plan.out, /s3 chorus 32\.40–53\.73 s: 8 shots/);
    const applied = await cli('apply', '--proposal', proposalFile);
    assert.equal(applied.code, 0, applied.out);
    assert.match(applied.out, /Wrote 5 sections as scenes and 18 shots on the bars \(76\.00 s\)/);
    const after1 = readFileSync(join(dir, 'akuko.json'), 'utf8');
    assert.match((await cli('apply', '--proposal', proposalFile)).out, /Nothing created/);
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), after1, 'a second breakdown changes nothing');
    assert.equal((await cli('lint')).code, 0);
    assert.match((await cli('tag')).out, /Nothing to tag/);
  });

  it('intake --bpm makes the grid by hand; with no grid at all and no librosa it says so and writes nothing', async () => {
    const { dir, cli, state } = await songFolder();
    await cli('new', '--title', 'Synthetic Song', '--profile', 'music-video');
    const before = readFileSync(join(dir, 'akuko.json'), 'utf8');
    const prev = { py: process.env.AKUKO_PYTHON, path: process.env.PATH };
    process.env.AKUKO_PYTHON = 'akuko-no-such-python';
    process.env.PATH = '';
    try {
      const r = await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'));
      assert.equal(r.code, 1);
      assert.match(r.out, /no Python found.*--bpm <n>.*Nothing written/s);
    } finally {
      process.env.PATH = prev.path;
      if (prev.py === undefined) delete process.env.AKUKO_PYTHON; else process.env.AKUKO_PYTHON = prev.py;
    }
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), before);
    const r = await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--bpm', '90', '--first-bar', '0.4', '--song-map', join(FIX, 'song-map.txt'));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /by hand at 90 bpm/);
    assert.equal((await readBeatGrid(dir))!.source, 'manual');
    assert.equal((await state()).audio.lines!.length, 10);
  });

  it('the song route is named among the intake routes; new --profile must name a profile that exists', async () => {
    const { dir, cli, state } = await songFolder();
    const bad = await cli('new', '--title', 'A Film', '--profile', 'musicvideo');
    assert.equal(bad.code, 2);
    assert.match(bad.out, /no "musicvideo" profile/);
    await cli('new', '--title', 'A Film');
    assert.match((await cli('intake', '--route', 'nonsense')).out, /screenplay, adapt, direct, import or song/);
    // A film project is never turned into a music video.
    const r = await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--bpm', '90');
    assert.equal(r.code, 1);
    assert.match(r.out, /not a music video; start one with `new --profile music-video`/);
    assert.doesNotMatch(r.out, /akuko: akuko:/, 'one prefix');
    assert.equal((await state()).project.profile, 'film');
  });

  it('a second intake keeps a hand-corrected grid unless asked to replace it; a grid edited after intake stops the breakdown', async () => {
    const { dir, cli, state } = await songFolder();
    await cli('new', '--title', 'Synthetic Song', '--profile', 'music-video');
    const base = ['intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--song-map', join(FIX, 'song-map.txt')];
    assert.equal((await cli(...base, '--grid', join(FIX, 'beat-grid.manual.json'))).code, 0);
    // The person corrects the stored grid by hand, then runs intake again with no grid flag: it is kept (no detection).
    const file = join(dir, 'audio', 'beat-grid.json');
    const fixed = { ...manualGrid(), bpm: 90.5 };
    await writeFile(file, serializeBeatGrid(fixed));
    const again = await cli(...base);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /kept from audio\/beat-grid\.json/);
    assert.equal((await readBeatGrid(dir))!.bpm, 90.5);
    let p = await state();
    const asset = p.assets.find((a) => a.id === 'audio-beat-grid')!;
    assert.equal(asset.status, 'pending-review');
    assert.equal(asset.file!.hash, createHash('sha256').update(readFileSync(file)).digest('hex'), 'the reviewed file is recorded by its hash');
    // Approved, then edited behind akuko's back: the breakdown refuses until intake records it again.
    const host = createLocalHost({ projectDir: dir });
    p = await host.readState();
    p.stages.intake = { state: 'approved' };
    p.stages.breakdown = { state: 'not-started' };
    for (const a of p.assets) a.status = 'approved';
    await host.writeState(p);
    await writeFile(file, serializeBeatGrid({ ...fixed, bpm: 91 }));
    const before = readFileSync(join(dir, 'akuko.json'), 'utf8');
    const refused = await cli('apply');
    assert.equal(refused.code, 1);
    assert.match(refused.out, /audio\/beat-grid\.json changed since intake recorded it/);
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), before, 'nothing written');
  });
});

const find = (n: XmlNode, name: string): XmlNode | undefined => (n.name === name ? n : n.children.map((c) => find(c, name)).find((x) => x !== undefined));

/** The FCPXML spine, frame by frame: the shot each frame shows ('' for a gap that names no shot). */
function fcpxmlFrames(xml: string, fps: Parameters<typeof parseFcpTime>[1], shotIds: Set<string>): string[] {
  const root = parseXml(xml);
  const assets = new Map(find(root, 'resources')!.children.filter((c) => c.name === 'asset').map((a) => [a.attrs.id!, a.attrs.name!] as const));
  const seq = find(root, 'sequence')!;
  const start = parseFcpTime(seq.attrs.tcStart!, fps);
  const total = parseFcpTime(seq.attrs.duration!, fps);
  const owners = new Array<string>(total).fill('?');
  let cursor = 0;
  for (const el of find(seq, 'spine')!.children.filter((c) => ['asset-clip', 'video', 'gap'].includes(c.name))) {
    const at = parseFcpTime(el.attrs.offset!, fps) - start;
    const frames = parseFcpTime(el.attrs.duration!, fps);
    assert.equal(at, cursor, 'the spine has no holes');
    let who: string;
    if (el.name === 'gap') who = el.attrs.name!.replace(/ \(gap\)$/, '');
    else {
      const m = /^\d+_(.+?)(?:_still|_lipsync)?$/.exec(assets.get(el.attrs.ref!)!);
      who = m![1]!;
    }
    assert.ok(who === '' || shotIds.has(who), `spine element names a shot (${who})`);
    owners.fill(who, at, at + frames);
    cursor = at + frames;
  }
  assert.equal(cursor, total, 'the spine fills the sequence');
  return owners;
}

function roughFrames(plan: RoughPlan): string[] {
  const owners = new Array<string>(plan.totalFrames).fill('?');
  for (const s of plan.segments) owners.fill(s.card?.asset ?? s.shot, s.at, s.at + s.frames);
  return owners;
}

describe('music-video profile: the synthetic song end to end', () => {
  it('intake -> breakdown -> rough cut -> Resolve handoff, with the rough cut and the FCPXML on the same frames', async () => {
    const { dir, cli, state } = await songFolder();
    await cli('new', '--title', 'Synthetic Song', '--profile', 'music-video');
    assert.equal((await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--song-map', join(FIX, 'song-map.txt'), '--grid', join(FIX, 'beat-grid.manual.json'))).code, 0);
    let host = createLocalHost({ projectDir: dir });
    let p = await host.readState();
    p.stages.intake = { state: 'approved' };
    p.stages.breakdown = { state: 'not-started' };
    for (const a of p.assets) a.status = 'approved';
    await host.writeState(p);
    const proposalFile = join(dir, '..', 'proposal.json');
    await copyFile(join(FIX, 'proposal.json'), proposalFile);
    assert.equal((await cli('apply', '--proposal', proposalFile)).code, 0);

    // What later stages would bring, stood in for: the shots approved, a key frame for each (two still missing), a
    // move on one still.
    host = createLocalHost({ projectDir: dir });
    p = await host.readState();
    const missing = new Set(['s3_b16', 's5_b27']);
    for (const s of p.shots) {
      s.status = 'approved';
      if (s.id === 's2_b5') { s.treatment = 'still-move'; s.move = { from_scale: 1, to_scale: 1.12, x: -30, y: -12 }; }
      if (missing.has(s.id)) continue;
      const uri = `board/keyframes/${s.id}.png`;
      await mkdir(join(dir, 'board', 'keyframes'), { recursive: true });
      await writeFile(join(dir, ...uri.split('/')), PNG_BYTES);
      p.assets.push({ id: `${s.id}_keyframe`, kind: 'keyframe', stage: 'keyframes', status: 'approved', owner: s.id, tags: ['keyframe'], comments: [], file: { uri, mime: 'image/png' } });
    }
    p = AkukoProjectSchema.parse(p);
    await host.writeState(p);

    // The rough cut as a review unit (ffmpeg faked: the plan is what is under test).
    const rc = await assemble(['roughcut', '--project', dir], { rough: { available: true, run: fakeRun(), versionText: 'ffmpeg version 9.0.1' }, now: T0 });
    assert.equal(rc.code, 0, rc.out);
    const unit = (await state()).assets.find((a) => a.id === ROUGHCUT_ID)!;
    assert.equal(unit.status, 'pending-review');

    // The Resolve handoff, and the two on the same frames.
    const out = join(await scratch(), 'export');
    const ex = await writeExport({ project: await state(), projectDir: dir, outDir: out, moves: 'keyframes' });
    const xml = readFileSync(join(out, 'timeline.fcpxml'), 'utf8');
    const { plan: rough } = await planCut(await state(), (uri) => localPath(dir, uri), dir, undefined);
    assert.equal(rough.mode, 'master');
    const fcp = fcpxmlFrames(xml, ex.plan.fps, new Set(p.shots.map((s) => s.id)));
    const cut = roughFrames(rough);
    assert.equal(cut.length, fcp.length, `the film's length: rough cut ${cut.length} frames, FCPXML ${fcp.length}`);
    assert.equal(cut.length, Math.round(SONG.seconds * 24), 'the whole song at 24 fps');
    assert.deepEqual(cut, fcp, 'every shot covers the same frames in the rough cut and in the FCPXML');
    const manifest = JSON.parse(readFileSync(join(dir, ...unit.file!.uri.replace(/\.mp4$/, '.json').split('/')), 'utf8')) as { summary: string[] };
    assert.match(manifest.summary[0]!, new RegExp(`, ${cut.length} frames$`), 'the rendered rough cut has the same length');
    // Each shot starts on the frame its bar starts on.
    for (const s of p.shots) {
      const f = cut.indexOf(s.id);
      if (f >= 0) assert.equal(f, Math.round(s.film!.in_s * 24), `${s.id} starts on its bar's frame`);
    }
  });
});
