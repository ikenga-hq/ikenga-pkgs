// Lyric videos and visualizers: shots made on this machine with HyperFrames, at no provider spend. Tested here: the
// treatment rules, the typography entry, the plan (card times on the master's frames, the visualizer's loop), a full
// lyric video on the synthetic song with an empty ledger, and the placement of the units in the rough cut and the
// Resolve export. HyperFrames is faked (it writes a file); a real render runs only with AKUKO_REAL_RENDER=1.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isLyricLine, parseBeatGrid, readBeatGrid, type BeatGrid } from '../audio/beat-grid.ts';
import { rolesFor, filmLook } from '../bible/plan.ts';
import { run as breakdown } from '../breakdown/cli.ts';
import { createProject } from '../breakdown/intake.ts';
import { SONG, clickTrackWav } from '../fixtures/music-video-synthetic/click.ts';
import { foldDecisions } from '../decisions/fold.ts';
import { loadConformedFile } from '../decisions/conformed.ts';
import { shotStyles } from '../keyframes/plan.ts';
import { createLocalHost } from '../hosts/local.ts';
import { PNG_BYTES } from '../providers/gemini-image/__fixtures__/mock-net.ts';
import { parseXml, type XmlNode } from '../handoff/__fixtures__/xml.ts';
import { localPath, writeExport } from '../handoff/write.ts';
import { parseFcpTime } from '../handoff/timecode.ts';
import { planCut, run as assemble } from '../assemble/cli.ts';
import type { RoughPlan, RoughRunner } from '../assemble/rough.ts';
import { AkukoProjectSchema, DecisionSchema, type AkukoProject, type BibleEntry } from '../schema/akuko-project.ts';
import { run as motion } from './cli.ts';
import { motionRollup } from './stage.ts';
import {
  DEFAULT_TYPE_STYLE, TYPOGRAPHY_ID, beatTimes, glyphWarnings, ensureTypography, planLocal, runLocal, tweenValueAt, typeStyleNotes, typeStyleOf, typographyOf, type LocalUnitPlan,
} from './local.ts';
import { render } from '../engines/hyperframes/cli.ts';
import { estimateFilm } from '../setup/estimate.ts';
import { isTypography, localTreatmentOf, treatmentOf, wantsClip, wantsMove } from './treatment.ts';

const FIX = fileURLToPath(new URL('../fixtures/music-video-synthetic/', import.meta.url));
const roots: string[] = [];
const scratch = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'akuko-local-test-')); roots.push(d); return d; };
after(async () => { for (const r of roots) await rm(r, { recursive: true, force: true }); });
const T0 = () => new Date('2026-12-01T10:00:00Z');
const FPS = 24;
const frame = (s: number): number => Math.round(s * FPS);

describe('local treatments: the rules', () => {
  it('a lyric-card or visualizer shot is free; a person\'s own treatment wins; no tier is needed', () => {
    for (const intent of ['lyric-card', 'visualizer'] as const) {
      assert.equal(localTreatmentOf({ intent }), intent);
      assert.equal(treatmentOf({ intent }), 'still', 'counted as a still: never a paid clip');
      assert.equal(wantsClip({ intent }), false);
      assert.equal(wantsClip({ intent, tier: 'A' }), false, 'even a hero-tier shot is not sent to a model');
      assert.equal(wantsMove({ intent }), false, 'the move is baked into the render, not left for the export');
      assert.equal(localTreatmentOf({ intent, treatment: 'still' }), undefined, 'treat --as still opts out');
      assert.equal(wantsClip({ intent, treatment: 'video' }), true, 'a person who asks for video gets video');
    }
    assert.equal(localTreatmentOf({ intent: 'performance' }), undefined);
    assert.equal(wantsClip({ intent: 'performance' }), true, 'today\'s behaviour is unchanged for every other shot');
  });
});

describe('typography: a reviewable bible entry', () => {
  const entry = (notes: string[]): Pick<BibleEntry, 'notes'> => ({ notes });
  it('reads key: value notes, keeps to the vendored fonts and weights, names what it cannot read', () => {
    assert.deepEqual(typeStyleOf(entry([])).style, DEFAULT_TYPE_STYLE);
    const r = typeStyleOf(entry(['font: newsreader', 'weight: 500', 'size: 96', 'color: #AABBCC', 'case: upper', 'align: left', 'position: upper', 'shadow: no', 'fade: 0.3', 'Keep it plain.']));
    assert.deepEqual(r.style, { font: 'Newsreader', weight: 400, size: 96, color: '#aabbcc', textCase: 'upper', align: 'left', position: 'upper', shadow: false, fade: 0.3 });
    assert.deepEqual(r.issues, [], 'weight 500 is snapped to the nearest Newsreader weight we ship (400); a free-text note is the person\'s');
    const bad = typeStyleOf(entry(['font: Comic Sans', 'size: 4', 'color: red', 'align: justify', 'fade: 7']));
    assert.equal(bad.issues.length, 5);
    assert.deepEqual(bad.style, DEFAULT_TYPE_STYLE, 'every bad note falls back to the default');
    assert.deepEqual(typeStyleOf(entry(typeStyleNotes())).style, DEFAULT_TYPE_STYLE, 'the notes a new entry carries read back as the defaults');
  });

  it('is added at pending-review, never approved, never replaced; it makes no image and stays out of every look', () => {
    const p0 = createProject({ title: 'X', now: T0 });
    p0.bible.styles.push({ id: 'dusk', stage: 'bible', status: 'approved', comments: [], name: 'Dusk', description: 'Low warm light.', notes: [], refs: [] });
    const { project: p1, created } = ensureTypography(p0, '2026-12-02T10:00:00Z');
    assert.equal(created, true);
    const t = typographyOf(p1)!;
    assert.equal(t.id, TYPOGRAPHY_ID);
    assert.equal(t.status, 'pending-review', 'only a person approves it');
    assert.equal(t.stage, 'bible');
    assert.equal(isTypography(t), true);
    assert.deepEqual(rolesFor('style', t), [], 'no lookbook is planned (nothing paid) for the type style');
    assert.deepEqual(rolesFor('style', p1.bible.styles[0]!), ['lookbook']);
    assert.equal(filmLook(p1), filmLook(p0), 'the film\'s look text does not carry the type style');
    const shot = { id: 's1', refs: [] } as never;
    assert.deepEqual(shotStyles(p1, shot).map((e) => e.id), ['dusk'], 'a key frame is not made "in" the type style');
    // It is reviewed on the board like any bible entry, but it neither holds the bible stage back nor reopens it.
    const approved = structuredClone(p1);
    approved.stages.bible = { state: 'approved' };
    approved.stages.keyframes = { state: 'in-progress' };
    typographyOf(approved)!.status = 'pending-review';
    const folded = foldDecisions(approved, []).project;
    assert.equal(folded.stages.bible.state, 'approved', 'a pending typography entry does not reopen an approved bible');
    assert.equal(folded.stages.keyframes.state, 'in-progress', 'and so locks nothing after it');
    const again = ensureTypography(p1, '2026-12-03T10:00:00Z');
    assert.equal(again.created, false);
    assert.equal(again.project, p1);
    AkukoProjectSchema.parse(p1);
  });
});

// ── the synthetic song as a lyric video and a visualizer ─────────────────

const proposal = (): unknown => {
  const pr = JSON.parse(readFileSync(join(FIX, 'proposal.json'), 'utf8')) as { sections: { n: number; kind?: string }[] };
  for (const s of pr.sections) {
    if (s.n === 2 || s.n === 3 || s.n === 4) s.kind = 'lyric-card';
    if (s.n === 5) s.kind = 'visualizer';
  }
  return pr;
};

/** A music-video project through intake and breakdown, every shot approved with an approved key frame, the shot kinds set. */
async function songProject(o: { typeApproved?: boolean } = {}): Promise<{ dir: string; host: ReturnType<typeof createLocalHost>; grid: BeatGrid }> {
  const dir = join(await scratch(), 'synthetic-song');
  await mkdir(join(dir, 'audio'), { recursive: true });
  await mkdir(join(dir, 'script'), { recursive: true });
  await writeFile(join(dir, 'audio', 'master.wav'), clickTrackWav({ sampleRate: 8000 }));
  await copyFile(join(FIX, 'lyrics.lrc'), join(dir, 'script', 'lyrics.lrc'));
  const cli = (...a: string[]) => breakdown([a[0]!, '--project', dir, ...a.slice(1)], T0);
  assert.equal((await cli('new', '--title', 'Synthetic Song', '--profile', 'music-video')).code, 0);
  assert.equal((await cli('intake', '--route', 'song', '--master', join(dir, 'audio', 'master.wav'), '--lyrics', join(dir, 'script', 'lyrics.lrc'), '--song-map', join(FIX, 'song-map.txt'), '--grid', join(FIX, 'beat-grid.manual.json'))).code, 0);
  const host = createLocalHost({ projectDir: dir });
  let p = await host.readState();
  p.stages.intake = { state: 'approved' };
  p.stages.breakdown = { state: 'not-started' };
  for (const a of p.assets) a.status = 'approved';
  await host.writeState(p);
  const proposalFile = join(dir, '..', 'proposal.json');
  await writeFile(proposalFile, JSON.stringify(proposal()));
  const applied = await cli('apply', '--proposal', proposalFile);
  assert.equal(applied.code, 0, applied.out);
  p = await host.readState();
  await mkdir(join(dir, 'board', 'keyframes'), { recursive: true });
  for (const s of p.shots) {
    s.status = 'approved';
    const uri = `board/keyframes/${s.id}.png`;
    await writeFile(join(dir, ...uri.split('/')), PNG_BYTES);
    p.assets.push({ id: `${s.id}_keyframe`, kind: 'keyframe', stage: 'keyframes', status: 'approved', owner: s.id, tags: ['keyframe'], comments: [], file: { uri, mime: 'image/png' } });
  }
  if (o.typeApproved !== false) {
    p = ensureTypography(p, '2026-12-01T09:00:00Z').project;
    typographyOf(p)!.status = 'approved'; // a person has approved the type style
  }
  await host.writeState(AkukoProjectSchema.parse(p));
  const grid = (await readBeatGrid(dir, SONG.seconds))!;
  return { dir, host, grid };
}

/** A fake HyperFrames: records what was staged and writes a file where the output goes. */
function fakeRender() {
  const staged: { dir: string; html: string; output: string; fps?: number }[] = [];
  const fn = async (dir: string, o: { output: string; fps?: number }) => {
    staged.push({ dir, html: await readFile(join(dir, 'index.html'), 'utf8'), output: o.output, ...(o.fps !== undefined ? { fps: o.fps } : {}) });
    await writeFile(o.output, `fake mp4 ${staged.length}`);
    return { output: o.output, ms: 1, frames: null, videoSeconds: null, renderedInSeconds: null, pipeline: null, warnings: [] };
  };
  return { staged, fn };
}

/** The variable values a staged index.html mounts its block with. */
function mountedValues(html: string): Record<string, unknown> {
  const raw = /data-variable-values='([^']*)'/.exec(html)![1]!;
  return JSON.parse(raw.replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&amp;/g, '&')) as Record<string, unknown>;
}

describe('lyric video on the synthetic song', () => {
  it('plans a card for every lyric line inside a lyric-card shot, on the master\'s frames, and a loop for the visualizer', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const plan = planLocal(p, { grid });
    const lyric = plan.units.filter((u) => u.treatment === 'lyric-card');
    const viz = plan.units.filter((u) => u.treatment === 'visualizer');
    assert.ok(lyric.length >= 10 && viz.length >= 1, `${lyric.length} lyric shots, ${viz.length} visualizer shots`);
    assert.ok(plan.units.every((u) => u.waiting === undefined && u.key !== undefined), 'every key frame is approved: all ready');
    // Every lyric line is carded somewhere, and no line is carded where it is not.
    const lines = (p.audio.lines ?? []).filter(isLyricLine);
    for (const l of lines) {
      const cards = lyric.flatMap((u) => u.cards.filter((c) => c.line === l.id));
      assert.ok(cards.length >= 1, `${l.id} is on screen`);
    }
    for (const u of lyric) for (const c of u.cards) {
      const l = lines.find((x) => x.id === c.line)!;
      assert.equal(c.text, l.text);
      assert.ok(c.out > c.in && c.in_f >= 0 && c.out_f <= u.slotFrames, 'a card lives inside its shot');
    }
  });

  it('card in and out are within one frame of the line times (on the film\'s own frames)', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const lines = (p.audio.lines ?? []).filter(isLyricLine);
    const lyric = planLocal(p, { grid }).units.filter((u) => u.treatment === 'lyric-card');
    const seen = new Set<string>();
    for (const u of lyric) {
      const shotInF = frame(u.film.in_s);
      for (const c of u.cards) {
        const l = lines.find((x) => x.id === c.line)!;
        const inAbs = (shotInF + c.in_f) / FPS;
        const outAbs = (shotInF + c.out_f) / FPS;
        // A line that starts before this shot (or runs past it) is clipped to the shot: it carries on in the next one.
        if (l.film_in_s >= u.film.in_s) { assert.ok(Math.abs(inAbs - l.film_in_s) <= 1 / FPS, `${l.id} in: ${inAbs} vs ${l.film_in_s}`); seen.add(`${l.id}:in`); }
        if (l.film_out_s <= u.film.out_s) { assert.ok(Math.abs(outAbs - l.film_out_s) <= 1 / FPS, `${l.id} out: ${outAbs} vs ${l.film_out_s}`); seen.add(`${l.id}:out`); }
      }
    }
    // Stitching the pieces of a clipped line together gives the whole line.
    for (const l of lines) {
      const spans = lyric.flatMap((u) => u.cards.filter((c) => c.line === l.id).map((c) => [(frame(u.film.in_s) + c.in_f) / FPS, (frame(u.film.in_s) + c.out_f) / FPS] as const)).sort((a, b) => a[0] - b[0]);
      assert.ok(spans.length >= 1);
      assert.ok(Math.abs(spans[0]![0] - l.film_in_s) <= 1 / FPS, `${l.id} starts on its line`);
      assert.ok(Math.abs(spans.at(-1)![1] - l.film_out_s) <= 1 / FPS, `${l.id} ends on its line`);
      for (let i = 1; i < spans.length; i++) assert.ok(Math.abs(spans[i]![0] - spans[i - 1]![1]) <= 1 / FPS, `${l.id} has no hole between its pieces`);
    }
    assert.ok(seen.size > 10, 'whole lines were checked in and out');
  });

  it('renders a full lyric video with zero paid calls: the ledger, the budget and the pending spend stay empty', async () => {
    const { dir, host, grid } = await songProject();
    const before = await host.readState();
    assert.deepEqual([before.ledger.length, before.pending_spend.length, before.budget?.spent ?? 0], [0, 0, 0]);
    const fake = fakeRender();
    const r = await runLocal(host, { projectDir: dir, grid, render: fake.fn, now: () => '2026-12-02T10:00:00Z' });
    const plan = planLocal(before, { grid });
    assert.equal(r.rendered.length, plan.units.length, 'every lyric-card and visualizer shot is made');
    assert.deepEqual(r.skipped, []);
    const p = await host.readState();
    assert.deepEqual(p.ledger, [], 'the spend ledger is empty');
    assert.deepEqual(p.pending_spend, []);
    assert.equal(p.budget?.spent ?? 0, 0);
    const est = estimateFilm(p, { imageProvider: 'gemini-image' });
    // The other kinds (texture, performance) still price a clip as before; the lyric and visualizer shots price none.
    assert.equal(est.stages.motion.units, p.shots.filter((x) => localTreatmentOf(x) === undefined).length, 'a clip is priced only for the shots that are not made here');
    assert.equal(est.treatments.still, plan.units.length, 'and each made-here shot is counted as a still');
    // Each unit: the shot's clip, from this machine, at pending-review, with its film time.
    for (const u of plan.units) {
      const a = p.assets.find((x) => x.id === u.unit)!;
      assert.equal(a.kind, 'clip');
      assert.equal(a.stage, 'motion');
      assert.equal(a.status, 'pending-review', 'never approved by code');
      assert.equal(a.provider, 'hyperframes');
      assert.equal(a.owner, u.shot);
      assert.deepEqual(a.film, u.film);
      assert.ok(a.tags.includes(`treatment:${u.treatment}`) && a.tags.includes('local-treatment'));
      assert.ok(a.file!.uri.startsWith(`motion/${u.shot}/`) && a.file!.hash);
    }
    assert.equal(typographyOf(p)!.status, 'approved', 'the type style is a person\'s call; the render never touches it');
    // What was staged: the block, the fonts, the key frame; durations are one frame past the slot.
    assert.equal(fake.staged.length, plan.units.length);
    assert.ok(fake.staged.every((s) => s.fps === FPS));
    const one = fake.staged.find((s) => s.html.includes('compositions/lyric-card.html'))!;
    const vals = mountedValues(one.html);
    const u0 = plan.units.find((u) => u.treatment === 'lyric-card')!;
    assert.deepEqual(JSON.parse(vals.cards as string), u0.cards.map((c) => ({ text: c.text, in: c.in, out: c.out, ...(c.clipIn ? { ci: 1 } : {}), ...(c.clipOut ? { co: 1 } : {}) })));
    assert.equal(vals.src, 'assets/keyframe.png');
    assert.match(one.html, new RegExp(`data-duration="${u0.frames / FPS}"`));
    // The project stays valid, and a second run makes nothing new.
    AkukoProjectSchema.parse(p);
    const again = await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    assert.deepEqual(again.rendered, []);
    assert.equal(again.current.length, plan.units.length);
  });

  it('a shot whose key frame is not approved waits; an approved clip whose inputs changed is left alone and reported', async () => {
    const { dir, host, grid } = await songProject();
    let p = await host.readState();
    const target = planLocal(p, { grid }).units.find((u) => u.treatment === 'lyric-card')!;
    p.assets.find((a) => a.id === `${target.shot}_keyframe`)!.status = 'pending-review';
    await host.writeState(p);
    const fake = fakeRender();
    const r1 = await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    assert.ok(r1.skipped.some((s) => s.unit === target.unit && /key frame is not approved/.test(s.why)));
    assert.ok(!r1.rendered.includes(target.unit));
    p = await host.readState();
    p.assets.find((a) => a.id === `${target.shot}_keyframe`)!.status = 'approved';
    await host.writeState(p);
    assert.deepEqual((await runLocal(host, { projectDir: dir, grid, render: fake.fn })).rendered, [target.unit]);
    // A person approves it; then the type style changes: the approved clip is not replaced behind their back.
    p = await host.readState();
    p.assets.find((a) => a.id === target.unit)!.status = 'approved';
    typographyOf(p)!.notes = ['font: Newsreader', 'size: 90'];
    await host.writeState(p);
    const r3 = await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    assert.ok(r3.stale.includes(target.unit));
    assert.equal((await host.readState()).assets.find((a) => a.id === target.unit)!.status, 'approved');
    // An unapproved one is re-made when its inputs change, and goes back to review.
    p = await host.readState();
    p.assets.find((a) => a.id === target.unit)!.status = 'needs-rework';
    await host.writeState(p);
    const r4 = await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    assert.deepEqual(r4.rendered, [target.unit]);
    assert.equal((await host.readState()).assets.find((a) => a.id === target.unit)!.status, 'pending-review');
  });

  it('never overwrites a clip that was not made here', async () => {
    const { dir, host, grid } = await songProject();
    const p = await host.readState();
    const target = planLocal(p, { grid }).units[0]!;
    p.assets.push({ id: target.unit, kind: 'clip', stage: 'motion', status: 'approved', owner: target.shot, tags: [], comments: [], provider: 'fal-video', file: { uri: 'motion/paid.mp4', mime: 'video/mp4' } });
    await host.writeState(p);
    const r = await runLocal(host, { projectDir: dir, grid, only: [target.shot], render: fakeRender().fn });
    assert.deepEqual(r.rendered, []);
    assert.match(r.skipped[0]!.why, /not made here; it is never overwritten/);
  });
});

describe('visualizer: a loop that ends where it began', () => {
  it('the state at the loop point equals the state at 0, for every layer, and the file\'s last frame is its first', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const viz = planLocal(p, { grid }).units.filter((u) => u.treatment === 'visualizer');
    assert.ok(viz.length >= 1);
    for (const u of viz) {
      assert.equal(u.frames, u.loopFrames + 1, 'one frame past the loop');
      const last = (u.frames - 1) / FPS;
      for (const [target, prop] of [['pulse', 'scale'], ['sway', 'x'], ['glow', 'opacity']] as const) {
        const first = tweenValueAt(u.tweens, target, prop, 0);
        assert.equal(tweenValueAt(u.tweens, target, prop, last), first, `${u.shot} ${target}.${prop}: first frame == last frame`);
      }
      // It moves in between (a flat loop would "match" too): the pulse leaves rest on a beat and the sway leaves 0.
      const swing = Array.from({ length: u.loopFrames }, (_, f) => tweenValueAt(u.tweens, 'sway', 'x', f / FPS));
      assert.ok(Math.max(...swing) > 30 && Math.min(...swing) >= 0, 'it sways out and back');
      const pulses = Array.from({ length: u.loopFrames }, (_, f) => tweenValueAt(u.tweens, 'pulse', 'scale', f / FPS));
      assert.ok(Math.max(...pulses) > 1.03, 'it pulses');
      // Continuity at the seam: the frame before the loop point is close to the first (no jump).
      const prev = tweenValueAt(u.tweens, 'sway', 'x', (u.loopFrames - 1) / FPS);
      assert.ok(Math.abs(prev) < 3, `the sway eases into the seam (${prev})`);
    }
  });

  it('pulses land on the beat grid\'s beats (frames), downbeats harder', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const u = planLocal(p, { grid }).units.find((x) => x.treatment === 'visualizer')! as LocalUnitPlan;
    const ups = u.tweens.filter((t) => t.target === 'pulse' && t.to > t.from);
    assert.ok(ups.length >= 4);
    const inF = frame(u.film.in_s);
    const beatFrames = new Set(beatTimes(grid).map((b) => frame(b) - inF));
    for (const t of ups) assert.ok(beatFrames.has(Math.round(t.at * FPS)), `a pulse starts on a beat (${t.at} s)`);
    const downFrames = new Set(grid.downbeats_s.map((d) => frame(d) - inF));
    for (const t of ups) assert.equal(t.to === 1.07, downFrames.has(Math.round(t.at * FPS)), 'a downbeat pulses to 1.07, any other beat to 1.035');
  });

  it('with no beat grid it waits and says so; with a grid made of a bare tempo it still loops', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    assert.match(planLocal(p).units.find((u) => u.treatment === 'visualizer')!.waiting!, /no beat grid/);
    const bare = parseBeatGrid({ ...grid, beats_s: undefined }, SONG.seconds);
    delete (bare as { beats_s?: number[] }).beats_s;
    const u = planLocal(p, { grid: bare }).units.find((x) => x.treatment === 'visualizer')!;
    assert.equal(u.waiting, undefined);
    assert.equal(tweenValueAt(u.tweens, 'pulse', 'scale', 0), tweenValueAt(u.tweens, 'pulse', 'scale', (u.frames - 1) / FPS));
  });

  it('the staged composition carries the same tweens the test evaluates', async () => {
    const { dir, host, grid } = await songProject();
    const fake = fakeRender();
    await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    const viz = planLocal(await host.readState(), { grid }).units.find((x) => x.treatment === 'visualizer')!;
    const html = fake.staged.find((s) => s.html.includes('compositions/visualizer.html'))!.html;
    const vals = mountedValues(html);
    assert.deepEqual(JSON.parse(vals.tweens as string), viz.tweens);
    assert.equal(vals.duration, viz.loopFrames / FPS, 'the loop is a whole number of frames');
  });
});

// ── placement: the rough cut and the Resolve export ──────────────────────

const find = (n: XmlNode, name: string): XmlNode | undefined => (n.name === name ? n : n.children.map((c) => find(c, name)).find((x) => x !== undefined));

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
    else who = /^\d+_(.+?)(?:_still|_lipsync)?$/.exec(assets.get(el.attrs.ref!)!)![1]!;
    assert.ok(who === '' || shotIds.has(who), `spine element names a shot (${who})`);
    owners.fill(who, at, at + frames);
    cursor = at + frames;
  }
  assert.equal(cursor, total);
  return owners;
}

const roughFrames = (plan: RoughPlan): string[] => {
  const owners = new Array<string>(plan.totalFrames).fill('?');
  for (const s of plan.segments) owners.fill(s.card?.asset ?? s.shot, s.at, s.at + s.frames);
  return owners;
};

const fakeFfmpeg = (): RoughRunner => async (_cmd, args) => {
  const last = args[args.length - 1]!;
  if (last.endsWith('.mp4')) await writeFile(last, 'fake');
  return args.includes('ebur128=framelog=quiet') ? '  Integrated loudness:\n    I:         -16.3 LUFS\n' : '';
};

describe('placement: the units go through the rough cut and the export like any picture', () => {
  it('approved lyric and visualizer clips are placed by `assemble roughcut` and the FCPXML on the same frames; an unapproved one is not', async () => {
    const { dir, host, grid } = await songProject();
    await runLocal(host, { projectDir: dir, grid, render: fakeRender().fn });
    let p = await host.readState();
    const units = planLocal(p, { grid }).units;
    const held = units[0]!; // left at pending-review: a person has not approved it
    for (const a of p.assets) if (a.id.endsWith('_clip') && a.id !== held.unit) a.status = 'approved';
    await host.writeState(p);
    p = await host.readState();

    const rc = await assemble(['roughcut', '--project', dir], { rough: { available: true, run: fakeFfmpeg(), versionText: 'ffmpeg version 9.0.1' }, now: T0 });
    assert.equal(rc.code, 0, rc.out);
    const { plan: rough } = await planCut(p, (uri) => localPath(dir, uri), dir, undefined);
    assert.equal(rough.mode, 'master');
    const clipSegs = rough.segments.filter((s) => s.source === 'clip');
    assert.deepEqual(clipSegs.map((s) => s.shot).sort(), units.map((u) => u.shot).filter((s) => s !== held.shot).sort(), 'every approved unit is cut in as a clip');
    const heldSeg = rough.segments.find((s) => s.shot === held.shot)!;
    assert.equal(heldSeg.source, 'keyframe', 'the unapproved one shows its key frame, not the unreviewed clip');

    const out = join(await scratch(), 'export');
    const ex = await writeExport({ project: p, projectDir: dir, outDir: out, moves: 'keyframes' });
    const fcp = fcpxmlFrames(readFileSync(join(out, 'timeline.fcpxml'), 'utf8'), ex.plan.fps, new Set(p.shots.map((s) => s.id)));
    const cut = roughFrames(rough);
    assert.equal(cut.length, fcp.length);
    assert.deepEqual(cut, fcp, 'the rough cut and the FCPXML cover the same frames, shot by shot');
    const placed = ex.plan.video.filter((v) => v.kind === 'clip' && v.from === 'clip').map((v) => v.shot).sort();
    assert.deepEqual(placed, clipSegs.map((s) => s.shot).sort(), 'the export places the same units');
    // Each unit starts on its own shot's frame.
    for (const u of units) if (u.shot !== held.shot) assert.equal(cut.indexOf(u.shot), frame(u.film.in_s), `${u.shot} starts on its bar's frame`);
  });
});

describe('review fixes: the motion stage, the type style, short renders, clipped cards, other alphabets', () => {
  const approveAll = (p: AkukoProject, except: string[] = []) => { for (const a of p.assets) if (a.stage === 'motion' && !except.includes(a.id)) a.status = 'approved'; };

  it('a lyric-card clip is active in the motion stage: approving the paid clip alone does not approve motion, a send-back reopens it, an all-lyric film can approve', async () => {
    const { dir, host, grid } = await songProject();
    await runLocal(host, { projectDir: dir, grid, render: fakeRender().fn });
    const base = await host.readState();
    const local = planLocal(base, { grid }).units;
    const isLocal = (id: string) => local.some((u) => u.shot === id);
    const conformed = loadConformedFile(join(fileURLToPath(new URL('../views/', import.meta.url)), 'conformed.json'));
    let k = 0;
    const dec = (action: 'approve' | 'request-changes', unit: string) => DecisionSchema.parse({
      id: `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`, action, unit, stage: 'motion', by: 'you', at: `2026-12-03T10:${String(k).padStart(2, '0')}:00Z`, view: 'default-board@0.2',
      ...(action === 'approve' ? {} : { text: 'not yet' }),
    });
    const motionAfter = (q: AkukoProject, ds: ReturnType<typeof dec>[]) => foldDecisions(q, ds, { conformed }).project.stages.motion.state;
    const lyricShot = local.find((u) => u.treatment === 'lyric-card')!;
    // Mixed: one shot is a paid video shot, the rest are made here.
    const mixed = structuredClone(base);
    const paid = mixed.shots.find((s) => !isLocal(s.id))!;
    for (const s of mixed.shots) if (!isLocal(s.id)) s.treatment = s.id === paid.id ? 'video' : 'still';
    mixed.assets = mixed.assets.filter((a) => !a.id.endsWith('_clip') || local.some((u) => u.unit === a.id && u.shot === lyricShot.shot));
    mixed.assets.push({ id: `${paid.id}_clip`, kind: 'clip', stage: 'motion', status: 'pending-review', owner: paid.id, tags: ['clip'], comments: [], provider: 'fal-video', file: { uri: 'motion/paid.mp4', mime: 'video/mp4' } });
    for (const u of local) if (u.shot !== lyricShot.shot) mixed.shots.find((x) => x.id === u.shot)!.treatment = 'still';
    mixed.assets.find((a) => a.id === lyricShot.unit)!.status = 'pending-review';
    mixed.stages.motion = { state: 'in-progress' };
    assert.notEqual(motionAfter(mixed, [dec('approve', `${paid.id}_clip`)]), 'approved', 'the unreviewed lyric clip keeps motion open');
    assert.equal(motionAfter(mixed, [dec('approve', `${paid.id}_clip`), dec('approve', lyricShot.unit)]), 'approved', 'with both reviewed it can close');
    // All local, every clip pending: approving each closes the stage; a send-back reopens it.
    const allLyric = structuredClone(base);
    for (const s of allLyric.shots) if (!isLocal(s.id)) s.treatment = 'still';
    allLyric.assets = allLyric.assets.filter((a) => !a.id.endsWith('_clip') || local.some((u) => u.unit === a.id));
    allLyric.stages.motion = { state: 'in-progress' };
    const ds = allLyric.assets.filter((a) => a.id.endsWith('_clip')).map((a) => dec('approve', a.id));
    assert.ok(ds.length >= 2);
    assert.equal(motionAfter(allLyric, ds), 'approved', 'an all-lyric film can approve motion');
    assert.notEqual(motionAfter(allLyric, [...ds, dec('request-changes', lyricShot.unit)]), 'approved', 'a send-back reopens motion');
  });

  it('a ready local shot with no clip yet is `unplanned` in the motion rollup', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const rollup = motionRollup(p);
    const units = planLocal(p, { grid }).units;
    assert.ok(units.some((u) => u.treatment === 'lyric-card') && units.some((u) => u.treatment === 'visualizer'));
    for (const u of units.filter((x) => x.treatment === 'visualizer' || x.cards.length > 0)) assert.ok(rollup.unplanned.includes(u.unit), `${u.unit} is waiting to be made`);
  });

  it('an explicit treatment wins, and only music-video shot ids are local', () => {
    assert.equal(localTreatmentOf({ id: 's2_b5', intent: 'lyric-card' }), 'lyric-card');
    assert.equal(localTreatmentOf({ id: 'sc1_sh1', intent: 'visualizer' }), undefined, 'a screenplay shot of that name is not a song shot');
    assert.equal(isTypography({ id: 'type-style', role: 'typography' }), true);
    assert.equal(isTypography({ id: 'my-font', role: 'typography' }), false, 'a person\'s own entry of that role is not the type style');
  });

  it('final lyric renders wait for the type style to be approved; drafts do not, and go to motion/drafts at the draft rate, unrecorded', async () => {
    const { dir, host, grid } = await songProject({ typeApproved: false });
    const p0 = ensureTypography(await host.readState(), '2026-12-01T09:00:00Z').project;
    await host.writeState(p0);
    const fake = fakeRender();
    const held = await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    const lyricUnits = planLocal(p0, { grid }).units.filter((u) => u.treatment === 'lyric-card');
    assert.ok(held.skipped.filter((x) => /typography is not approved/.test(x.why)).length === lyricUnits.length, 'every lyric card waits');
    assert.ok(held.rendered.every((id) => !lyricUnits.some((u) => u.unit === id)), 'and none is rendered');
    assert.ok(held.rendered.length >= 1, 'the visualizer does not use the type style');
    const target = lyricUnits[0]!;
    const before = (await host.readState()).assets.length;
    const d = await runLocal(host, { projectDir: dir, grid, only: [target.shot], draft: true, render: fake.fn });
    const staged = fake.staged.at(-1)!;
    assert.match(staged.output.replace(/\\/g, '/'), /\/motion\/drafts\/.*_draft\.mp4$/);
    assert.equal(staged.fps, undefined, 'a draft is at the draft rate (no fps given)');
    assert.equal((await host.readState()).assets.length, before, 'a draft is never recorded');
    assert.deepEqual(d.rendered, []);
  });

  it('a render shorter than the shot is refused and not recorded', async () => {
    const { dir, host, grid } = await songProject();
    const u = planLocal(await host.readState(), { grid }).units[0]!;
    const short = async (_d: string, o: { output: string }) => { await writeFile(o.output, 'x'); return { output: o.output, ms: 1, frames: u.frames - 3, videoSeconds: null, renderedInSeconds: null, pipeline: null, warnings: [] }; };
    const r = await runLocal(host, { projectDir: dir, grid, only: [u.shot], render: short });
    assert.deepEqual(r.rendered, []);
    assert.ok(r.skipped.some((x) => /not recorded/.test(x.why)));
    assert.equal((await host.readState()).assets.some((a) => a.id === u.unit), false);
  });

  it('a card clipped at a cut does not fade there: it is flagged in the plan and in what the block is given; a whole line still fades', async () => {
    const { dir, host, grid } = await songProject();
    const p = await host.readState();
    const plan = planLocal(p, { grid });
    const cards = plan.units.filter((u) => u.treatment === 'lyric-card').flatMap((u) => u.cards);
    assert.ok(cards.some((c) => c.clipIn) && cards.some((c) => c.clipOut), 'a line that spans a bar is clipped at a cut on both sides');
    assert.ok(cards.some((c) => !c.clipIn && !c.clipOut), 'and a whole line is not');
    const fake = fakeRender();
    await runLocal(host, { projectDir: dir, grid, render: fake.fn });
    const staged = fake.staged.find((s) => s.html.includes('compositions/lyric-card.html'))!;
    const given = JSON.parse(mountedValues(staged.html).cards as string) as { ci?: number; co?: number }[];
    assert.ok(given.length > 0);
    const clip = cards.find((c) => c.clipIn || c.clipOut);
    assert.ok(clip !== undefined);
    const hasFlags = fake.staged.some((s) => s.html.includes('lyric-card.html') && (JSON.parse(mountedValues(s.html).cards as string) as { ci?: number; co?: number }[]).some((c) => c.ci === 1 || c.co === 1));
    assert.equal(hasFlags, true);
  });

  it('warns about characters the vendored fonts do not cover, and covers Yoruba and Igbo', () => {
    assert.deepEqual(glyphWarnings('Ẹ̀gbẹ́ ọmọ ń yọ, Ịgbo ụlọ'), []);
    assert.equal(glyphWarnings('日本語 lyrics').length, 1);
    assert.equal(glyphWarnings('ė').length, 1, 'a decomposed mark the subsets do not declare is warned about');
  });

  it('a shot a line overlaps by less than a frame is not left waiting for a card (the stage can approve)', async () => {
    const { host, grid } = await songProject();
    const p = await host.readState();
    const shot = planLocal(p, { grid }).units.find((u) => u.treatment === 'lyric-card')!;
    const q = structuredClone(p);
    q.audio.lines = [{ id: 'lyric-1', kind: 'spoken', film_in_s: shot.film.in_s - 3, film_out_s: shot.film.in_s + 0.01, text: 'tail of a line' }] as never;
    assert.equal(planLocal(q, { grid, only: [shot.shot] }).units[0]!.cards.length, 0, 'planLocal drops the sliver');
    assert.equal(motionRollup(q).unplanned.includes(shot.unit), false, 'and the stage does not wait for it');
  });

  it('a bar that is not a whole number of beats still gets the same meter as the others', () => {
    const b = beatTimes({ bpm: 120, downbeats_s: [0, 2, 4, 6.4, 8.8] } as BeatGrid);
    assert.equal(b.filter((t) => t >= 4 && t < 6.4).length, 4, 'a 2.4 s bar at 120 bpm has 4 beats, not 5');
  });

  it('the beat times split each bar by its own length, and a lyric-card shot at the very end of the song is whole', () => {
    const b = beatTimes({ bpm: 120, downbeats_s: [0, 2, 3] } as BeatGrid);
    assert.deepEqual(b.slice(0, 5), [0, 0.5, 1, 1.5, 2], 'the first bar has its four beats');
    assert.ok(b.includes(3) && b.includes(2.5), 'a shorter bar is split by its own length');
  });
});

describe('the CLI', () => {
  it('local --dry-run lists what would be made and writes nothing; typography adds the entry once', async () => {
    const { dir, host } = await songProject({ typeApproved: false });
    const before = readFileSync(join(dir, 'akuko.json'), 'utf8');
    const r = await motion(['local', '--project', dir, '--dry-run']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /s2_b\d+_clip: lyric-card, \d+ cards?, \d+ frames at 24 fps; not made/);
    assert.match(r.out, /s5_b\d+_clip: visualizer, \d+ beat pulses/);
    assert.match(r.out, /Nothing was made/);
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), before);
    const t = await motion(['typography', '--project', dir]);
    assert.equal(t.code, 0, t.out);
    assert.match(t.out, /Added the typography entry "type-style" at pending-review/);
    assert.equal(typographyOf(await host.readState())!.status, 'pending-review');
    assert.match((await motion(['typography', '--project', dir])).out, /already has its typography entry/);
  });

  it('`local` with no HyperFrames says so and records nothing', async () => {
    const { dir, host } = await songProject();
    const r = await motion(['local', '--project', dir, '--hf', join(dir, 'no-such-hyperframes.mjs'), '--shot', 's2_b5']);
    assert.equal(r.code, 1);
    assert.deepEqual((await host.readState()).assets.filter((a) => a.id.endsWith('_clip')), []);
  });
});

// A real HyperFrames render, only when asked: AKUKO_REAL_RENDER=1 AKUKO_HYPERFRAMES_BIN=<hyperframes.mjs> (+ HYPERFRAMES_BROWSER_PATH on Windows).
describe('real render', { skip: process.env.AKUKO_REAL_RENDER === undefined }, () => {
  it('renders one lyric card shot and one visualizer shot with HyperFrames', async () => {
    const { dir, host, grid } = await songProject();
    const only = (u: LocalUnitPlan[], t: string) => u.find((x) => x.treatment === t)!.shot;
    const units = planLocal(await host.readState(), { grid }).units;
    const reported: { frames: number | null; want: number }[] = [];
    const real = async (d: string, o: Parameters<typeof render>[1], e?: Parameters<typeof render>[2]) => { const res = await render(d, o, e); const u = units.find((x) => o.output.includes(x.shot)); if (u) reported.push({ frames: res.frames, want: u.frames }); return res; };
    const r = await runLocal(host, { projectDir: dir, grid, only: [only(units, 'lyric-card'), only(units, 'visualizer')], render: real as never, engine: { bin: process.env.AKUKO_HYPERFRAMES_BIN! } });
    assert.equal(r.rendered.length, 2, JSON.stringify(r));
    for (const x of reported) assert.ok(x.frames === null || x.frames === x.want, `frames ${x.frames} vs ${x.want}`);
    const p = await host.readState();
    for (const id of r.rendered) assert.ok((await readFile(join(dir, ...p.assets.find((a) => a.id === id)!.file!.uri.split('/')))).length > 1000);
    assert.deepEqual(p.ledger, []);
  });
});
