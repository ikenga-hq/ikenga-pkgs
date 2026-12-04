// The rough cut as a review unit (`assemble roughcut`, `send-back`) and picture lock (`assemble lock`), on a project
// folder (host B), with ffmpeg faked: what is recorded in akuko.json, what is refused, and what is re-rendered.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { AkukoProjectSchema, type AkukoProject } from '../schema/akuko-project.ts';
import { buildExportProject } from '../handoff/__fixtures__/project.ts';
import { buildMasterProject } from '../handoff/__fixtures__/master.ts';
import { createLocalHost } from '../hosts/local.ts';
import { decideUnit } from '../review/chat.ts';
import { recordChat } from '../review/flags.ts';
import { run } from './cli.ts';
import {
  LOCK_REPLY, ROUGHCUT_ID, ROUGHCUT_NOTICE, RoughCutError, clearLock, cutChanges, fileStamp, lockDecision, partKey, renderVerdict, roughCutStatus, type RoughRunner, type RoughSegment,
} from './rough.ts';

const roots: string[] = [];
const scratch = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'akuko-roughcut-')); roots.push(d); return d; };
after(async () => { for (const r of roots) await rm(r, { recursive: true, force: true }); });

function fakeRun(): { run: RoughRunner; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run: async (_cmd, args) => {
      calls.push(args);
      const last = args[args.length - 1]!;
      if (last.endsWith('.mp4')) await writeFile(last, `fake ${calls.length}`);
      return args.includes('ebur128=framelog=quiet') ? '  Integrated loudness:\n    I:         -16.3 LUFS\n' : '';
    },
  };
}

/** A project folder on disk, a fake ffmpeg, and a clock that moves on a second per call. */
async function setup(o: { master?: boolean } = {}) {
  let dir = await scratch();
  let masterPath: string | undefined;
  if (o.master) {
    const m = await buildMasterProject(dir);
    dir = m.dir;
    masterPath = m.masterPath;
    await createLocalHost({ projectDir: dir }).writeState(m.project);
  } else await buildExportProject(dir);
  const fake = fakeRun();
  let t = Date.now();
  const now = (): Date => new Date((t += 1000));
  const opts = { rough: { available: true, run: fake.run, versionText: 'ffmpeg version 9.0.1' }, now };
  const cli = (...argv: string[]) => run([argv[0]!, '--project', dir, ...argv.slice(1)], opts);
  const state = (): Promise<AkukoProject> => createLocalHost({ projectDir: dir }).readState();
  const unit = async () => (await state()).assets.find((a) => a.id === ROUGHCUT_ID);
  const at = (): string => now().toISOString();
  /** A person's chat reply, recorded the ordinary way. */
  const approve = async (id: string): Promise<void> => { await recordChat(await state(), decideUnit(await state(), { unit: id, action: 'approve', said: `approve ${id}`, at: at() }), { dir }); };
  return { dir, fake, cli, state, unit, approve, at, now, masterPath, opts };
}

const partsOf = (calls: string[][]): string[][] => calls.filter((a) => !a.includes('concat') && !a.includes('[mix]') && !a.includes('ebur128=framelog=quiet') && !a.some((x) => x.endsWith('mix.txt')));

describe('assemble roughcut: the rough cut as a review unit', () => {
  it('renders and records ONE unit at pending-review, never approved; a second run renders nothing', async () => {
    const { dir, fake, cli, unit, state } = await setup();
    const r = await cli('roughcut');
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(ROUGHCUT_NOTICE));
    assert.match(r.out, /Recorded roughcut \(stage assemble\) at pending-review: only a person approves it\./);
    const u = (await unit())!;
    assert.equal(u.status, 'pending-review');
    assert.equal(u.stage, 'assemble');
    assert.equal((u as { kind: string }).kind, 'timeline');
    const digest = u.tags.find((x) => x.startsWith('cut:'))!.slice(4);
    assert.match(digest, /^[0-9a-f]{16}$/);
    assert.equal(u.file!.uri, `cut/rough/roughcut-${digest}.mp4`);
    assert.ok(existsSync(join(dir, 'cut', 'rough', `roughcut-${digest}.mp4`)));
    assert.ok(existsSync(join(dir, 'cut', 'rough', `roughcut-${digest}.json`)), 'the manifest beside it says what is in the cut');
    // The fixture's earlier stages are not all approved, so assemble is still `locked`: its gate is the fold's, not ours.
    assert.equal((await state()).stages.assemble.state, 'locked');

    const calls = fake.calls.length;
    const again = await cli('roughcut');
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /nothing to render/);
    assert.equal(fake.calls.length, calls, 'nothing rendered again');
    assert.equal((await unit())!.status, 'pending-review', 'still waiting for the person: never approved by code');

    const dry = await cli('roughcut', '--dry-run');
    assert.equal(dry.code, 0, dry.out);
  });

  it('refuses to replace a rough cut a person is reviewing, or has approved, when the cut changed; says what changed', async () => {
    const { dir, cli, unit, state, approve } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    // The cut changes under it: a clip waiting for review is approved.
    await approve('sc2_sh1_clip');
    const before = readFileSync(join(dir, 'akuko.json'), 'utf8');
    const r = await cli('roughcut');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /waiting for review no longer matches the cut\. Changed: sc2_sh1: was .*key frame.*; now .*clip sc2_sh1_clip/);
    assert.match(r.out, /Only a person sends it back/);
    assert.equal(readFileSync(join(dir, 'akuko.json'), 'utf8'), before, 'nothing written');

    await approve(ROUGHCUT_ID);
    assert.equal((await unit())!.status, 'approved');
    const r2 = await cli('roughcut');
    assert.equal(r2.code, 1, r2.out);
    assert.match(r2.out, /approved rough cut no longer matches the cut/);
    assert.equal((await state()).assets.find((a) => a.id === ROUGHCUT_ID)!.status, 'approved');
  });

  it('send-back on one shot: that shot back to its own stage in the person\'s words, the rough cut waits, then only its span is re-rendered with a "Revised:" comment', async () => {
    const { dir, fake, cli, unit, state, approve } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    const first = (await unit())!.file!.uri;
    const parts = partsOf(fake.calls).length;
    assert.ok(parts >= 10, `one part per segment (${parts})`);

    assert.equal((await cli('send-back', '--shot', 'sc3_sh2', '--text', 'too dark')).code, 1, 'a black shot shows nothing approved to send back');
    assert.match((await cli('send-back', '--shot', 'nope', '--text', 'x')).out, /no shot or card "nope"/);
    assert.match((await cli('send-back', '--shot', 'sc1_sh2')).out, /in the person's own words/);

    const sb = await cli('send-back', '--shot', 'sc1_sh2', '--text', 'the boat should already be moving');
    assert.equal(sb.code, 0, sb.out);
    let p = await state();
    const clip = p.assets.find((a) => a.id === 'sc1_sh2_clip')!;
    assert.equal(clip.status, 'needs-rework');
    assert.equal(clip.stage, 'motion', 'back to its own stage');
    assert.ok(clip.comments.some((c) => c.text === 'the boat should already be moving'));
    const rc = p.assets.find((a) => a.id === ROUGHCUT_ID)!;
    assert.equal(rc.status, 'needs-rework');
    assert.ok(rc.comments.some((c) => c.text === 'sc1_sh2: the boat should already be moving'));
    assert.ok(rc.tags.includes('waiting:sc1_sh2_clip'));

    // Waiting for the clip to be approved again.
    const wait = await cli('roughcut');
    assert.equal(wait.code, 1, wait.out);
    assert.match(wait.out, /sent back for sc1_sh2_clip \(needs-rework\)/);

    // The motion stage makes a new take (a new file), a person approves it.
    await writeFile(join(dir, 'motion', 'sc1_sh2', 'sc1_sh2_clip.mp4'), readFileSync(join(dir, 'motion', 'sc1_sh1', 'sc1_sh1_clip.mp4')));
    p = await state();
    const c2 = p.assets.find((a) => a.id === 'sc1_sh2_clip')!;
    c2.status = 'pending-review';
    c2.file = { ...c2.file!, hash: 'h-sc1_sh2_clip-take-2' };
    await createLocalHost({ projectDir: dir }).writeState(AkukoProjectSchema.parse(p));
    await approve('sc1_sh2_clip');

    const before = fake.calls.length;
    const r = await cli('roughcut');
    assert.equal(r.code, 0, r.out);
    const rendered = partsOf(fake.calls.slice(before));
    assert.equal(rendered.length, 1, `only the sent-back span is rendered anew (${rendered.length})`);
    assert.match(r.out, /Rendered 1 part\(s\) \(sc1_sh2\); reused \d+ unchanged\./);
    const u = (await unit())!;
    assert.equal(u.status, 'pending-review');
    assert.ok(!u.tags.some((x) => x.startsWith('waiting:')));
    const revised = u.comments.find((c) => c.author === 'agent' && c.text.startsWith('Revised:'))!;
    assert.match(revised.text, /What changed: sc1_sh2: was/);
    assert.match(revised.text, /Re-rendered 1 part\(s\) \(sc1_sh2\)/);
    assert.ok(existsSync(join(dir, ...first.split('/'))), 'the earlier render is kept');
    assert.notEqual(u.file!.uri, first);
  });

  it('a rough cut sent back with nothing changed is not rendered again', async () => {
    const { dir, cli, state } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    await recordChat(await state(), decideUnit(await state(), { unit: ROUGHCUT_ID, action: 'send-back', text: 'the pacing drags' }), { dir });
    const r = await cli('roughcut');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /nothing in the cut has changed since/);
  });
});

describe('assemble lock: picture lock on the person\'s exact words', () => {
  it('is recorded only on "lock picture" from a person, on the approved rough cut; is cleared when an approved shot changes', async () => {
    const { cli, unit, approve, state } = await setup();
    assert.equal((await cli('roughcut')).code, 0);

    const early = await cli('lock', '--said', LOCK_REPLY);
    assert.equal(early.code, 1);
    assert.match(early.out, /pending-review: a person approves it first/);

    await approve(ROUGHCUT_ID);
    const ask = await cli('lock');
    assert.equal(ask.code, 0, ask.out);
    assert.match(ask.out, /Picture is not locked\./);
    assert.match(ask.out, /only their exact reply "lock picture" counts/);

    for (const said of ['looks good', 'approved', 'ship it', 'lock it']) {
      const r = await cli('lock', '--said', said);
      assert.equal(r.code, 1, said);
      assert.match(r.out, /not-exact/);
    }
    assert.match((await cli('lock', '--said', LOCK_REPLY, '--by', 'agent')).out, /not-a-person/);

    const ok = await cli('lock', '--said', 'Lock picture.', '--via', 'review call');
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /Picture is LOCKED: you said "lock picture" .* \(via review call\)/);
    const u = (await unit())!;
    const note = u.comments.find((c) => /^lock picture · cut [0-9a-f]{16} · via review call$/.test(c.text))!;
    assert.ok(note, 'recorded as a note on the rough cut');
    assert.ok(note.decision, 'through a decision, like any other');
    assert.equal(u.status, 'approved', 'the lock does not change the status');
    assert.match((await cli('lock', '--said', LOCK_REPLY)).out, /already-locked/);

    // An approved shot changes: picture is no longer locked, and the next run says so on the unit.
    assert.equal((await cli('send-back', '--shot', 'sc1_sh1', '--text', 'hold on the face longer')).code, 0);
    const now = await cli('lock');
    assert.equal(now.code, 0, now.out);
    assert.match(now.out, /Picture lock cleared \(lock [0-9a-f-]{36}\): the cut changed after it was locked/);
    assert.match(now.out, /Picture is not locked: the lock you recorded at .* is no longer in force/);
    const cleared = (await unit())!.comments.filter((c) => c.author === 'agent' && c.text.startsWith('Picture lock cleared'));
    assert.equal(cleared.length, 1);
    assert.match(cleared[0]!.text, /Changed: sc1_sh1: was/);
    assert.equal((await cli('lock')).out.match(/Picture lock cleared/g), null, 'said once');
    assert.equal((await state()).assets.find((a) => a.id === ROUGHCUT_ID)!.status, 'needs-rework');
  });

  it('refuses a name not in the project\'s people, a rough cut that no longer shows the cut', () => {
    const p = AkukoProjectSchema.parse({
      format: 'akuko', schema_version: 1, project: { slug: 'x', title: 'X', profile: 'film', created_at: '2026-12-01T00:00:00Z' },
      scenes: [], shots: [], bible: {}, people: [{ id: 'ada', name: 'Ada', role: 'approver' }],
      assets: [{ id: ROUGHCUT_ID, kind: 'timeline', stage: 'assemble', status: 'approved', tags: [ROUGHCUT_ID, 'cut:00000000000000aa'], comments: [], file: { uri: 'cut/rough/roughcut-00000000000000aa.mp4', mime: 'video/mp4' } }],
    });
    const s = roughCutStatus(p, '00000000000000aa');
    assert.throws(() => lockDecision(p, s, { said: LOCK_REPLY, by: 'bo' }), (e: unknown) => e instanceof RoughCutError && e.code === 'unknown-person');
    const d = lockDecision(p, s, { said: LOCK_REPLY, by: 'ada', at: '2026-12-02T00:00:00Z', id: '00000000-0000-4000-8000-000000000001' });
    assert.equal(d.action, 'note');
    assert.equal(d.text, 'lock picture · cut 00000000000000aa');
    assert.throws(() => lockDecision(p, roughCutStatus(p, '00000000000000bb'), { said: LOCK_REPLY, by: 'ada' }), (e: unknown) => e instanceof RoughCutError && e.code === 'out-of-date');
  });

  it('a lock is void once the rough cut is not approved, or another cut is on file', () => {
    const unit = { id: ROUGHCUT_ID, kind: 'timeline', stage: 'assemble', status: 'approved', tags: [ROUGHCUT_ID, 'cut:00000000000000aa'], comments: [{ ts: '2026-12-02T00:00:00Z', stage: 'assemble', author: 'ada', text: 'lock picture · cut 00000000000000aa', decision: '00000000-0000-4000-8000-000000000001' }], file: { uri: 'cut/rough/roughcut-00000000000000aa.mp4', mime: 'video/mp4' } };
    const base = { format: 'akuko', schema_version: 1, project: { slug: 'x', title: 'X', profile: 'film', created_at: '2026-12-01T00:00:00Z' }, scenes: [], shots: [], bible: {} };
    const p = AkukoProjectSchema.parse({ ...base, assets: [unit] });
    assert.equal(roughCutStatus(p, '00000000000000aa').locked, true);
    const back = AkukoProjectSchema.parse({ ...base, assets: [{ ...unit, status: 'needs-rework' }] });
    const s = roughCutStatus(back, '00000000000000aa');
    assert.equal(s.locked, false);
    assert.match(s.lockVoid!, /needs-rework now/);
    assert.equal(s.clearDue, true);
    // An agent's words never lock.
    const agent = AkukoProjectSchema.parse({ ...base, assets: [{ ...unit, comments: [{ ...unit.comments[0]!, author: 'agent' }] }] });
    assert.equal(roughCutStatus(agent, '00000000000000aa').lock, undefined);
  });
});

describe('roughcut helpers', () => {
  it('cutChanges names what changed, shot by shot', () => {
    const a = ['frame: 1280x720', 'sc1_sh1 @0+24: clip c1 (x.mp4)', 'sc1_sh2 @24+24: key frame k2 (k2.png)'];
    const b = ['frame: 1280x720', 'sc1_sh1 @0+24: clip c1 (x.mp4)', 'sc1_sh2 @24+24: clip c2 (c2.mp4)', 'sc1_sh3 @48+12: black'];
    assert.deepEqual(cutChanges(a, b), ['sc1_sh2: was at frame 24+24: key frame k2 (k2.png); now at frame 24+24: clip c2 (c2.mp4)', 'sc1_sh3: new (at frame 48+12: black)']);
    assert.match(cutChanges(undefined, b)[0]!, /cannot be listed/);
  });

  it('renderVerdict: new, up to date, missing file', () => {
    const none = roughCutStatus(AkukoProjectSchema.parse({ format: 'akuko', schema_version: 1, project: { slug: 'x', title: 'X', profile: 'film', created_at: '2026-12-01T00:00:00Z' }, scenes: [], shots: [], bible: {}, assets: [] }), 'aa');
    assert.deepEqual(renderVerdict(none, { fileOnDisk: false, changes: [] }).go, true);
  });
});

// A real render of the synthetic 3-minute music video (real media made with ffmpeg first, not timed). Slow: run it on
// purpose, with AKUKO_ROUGHCUT_TIMING=1. The render itself must finish in under 10 minutes.
describe('assemble roughcut: a real 3-minute render', () => {
  const on = process.env.AKUKO_ROUGHCUT_TIMING === '1';
  it('renders the synthetic music video in under 10 minutes', { skip: on ? false : 'set AKUKO_ROUGHCUT_TIMING=1 to run (needs ffmpeg)', timeout: 30 * 60_000 }, async () => {
    const { buildMusicVideo } = await import('./__fixtures__/music-video.ts');
    const { dir } = await buildMusicVideo(await scratch(), { media: 'ffmpeg' });
    const t0 = performance.now();
    const r = await run(['roughcut', '--project', dir]);
    const seconds = (performance.now() - t0) / 1000;
    console.log(`roughcut render: ${seconds.toFixed(1)} s`);
    assert.equal(r.code, 0, r.out);
    assert.ok(seconds < 600, `rendered in ${seconds.toFixed(1)} s`);
    // The file has exactly the cut's frames.
    const unit = (await createLocalHost({ projectDir: dir }).readState()).assets.find((a) => a.id === ROUGHCUT_ID)!;
    const digest = unit.tags.find((t) => t.startsWith('cut:'))!.slice(4);
    const manifest = JSON.parse(readFileSync(join(dir, 'cut', 'rough', `roughcut-${digest}.json`), 'utf8')) as { summary: string[] };
    const want = Number(/, (\d+) frames$/.exec(manifest.summary[0]!)![1]);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', join(dir, ...unit.file!.uri.split('/'))], { encoding: 'utf8' });
    assert.equal(probe.status, 0, probe.stderr);
    assert.equal(Number(probe.stdout.trim()), want, `the render has the cut's ${want} frames`);
    const again = performance.now();
    assert.equal((await run(['roughcut', '--project', dir])).code, 0);
    assert.ok((performance.now() - again) / 1000 < 60, 'a second run renders nothing');
  });
});

describe('roughcut: what the review found', () => {
  it('a cleared lock never comes back in force, even when the lock was dated ahead of this clock', async () => {
    const { dir, cli, state, approve, unit, at } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    // A lock recorded on another device whose clock runs an hour ahead.
    const p = await state();
    const digest = (await unit())!.tags.find((t) => t.startsWith('cut:'))!.slice(4);
    const ahead = new Date(Date.now() + 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const d = lockDecision(p, roughCutStatus(p, digest), { said: LOCK_REPLY, at: ahead });
    await recordChat(p, [d], { dir });
    assert.equal(roughCutStatus(await state(), digest).locked, true);
    // The person sends the whole cut back, a run clears the lock, and the same cut is approved again.
    await recordChat(await state(), decideUnit(await state(), { unit: ROUGHCUT_ID, action: 'send-back', text: 'the pacing drags', at: at() }), { dir });
    const cleared = await cli('lock');
    assert.match(cleared.out, new RegExp(`Picture lock cleared \\(lock ${d.id}\\)`));
    await approve(ROUGHCUT_ID);
    const s = roughCutStatus(await state(), digest);
    assert.equal(s.locked, false, 'the cleared lock stays cleared');
    assert.match(s.lockVoid!, /cleared/);
    assert.equal(s.clearDue, false);
    assert.equal((await cli('lock')).out.match(/Picture lock cleared/g), null, 'and is not cleared twice');
    // The person locks again: the new lock counts, though the cleared one is dated after it; `lock` takes its time
    // from the run (there is no flag for it).
    const again = await cli('lock', '--said', LOCK_REPLY, '--at', ahead);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /Picture is LOCKED/);
    const mine = (await unit())!.comments.find((c) => c.text.startsWith('lock picture') && c.decision !== d.id)!;
    assert.ok(Date.parse(mine.ts) < Date.parse(ahead), 'not the --at time');
    assert.equal(roughCutStatus(await state(), digest).locked, true);
  });

  it('a master replaced in place, at the same length, changes the cut: the lock stops being in force and the change is named', async () => {
    const { cli, approve, unit, masterPath } = await setup({ master: true });
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    assert.equal((await cli('lock', '--said', LOCK_REPLY)).code, 0);
    const bytes = readFileSync(masterPath!);
    for (let i = 64; i < bytes.length; i += 97) bytes[i] = (bytes[i]! + 1) % 256; // a new mix, same size
    await writeFile(masterPath!, bytes);
    const r = await cli('lock');
    assert.match(r.out, /Picture lock cleared \(lock [0-9a-f-]{36}\): the cut changed after it was locked/);
    assert.match(r.out, /Changed: sound master/);
    assert.match(r.out, /Picture is not locked/);
    assert.equal((await unit())!.status, 'approved', 'a run never changes the status');
    const refused = await cli('roughcut');
    assert.equal(refused.code, 1, 'and the approved rough cut is not replaced without the person');
    assert.match(refused.out, /approved rough cut no longer matches the cut/);
  });

  it('a key frame edited outside akuko changes the cut too', async () => {
    const { dir, cli } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    const f = join(dir, 'board', 'keyframes', 'sc2_sh2_keyframe.png');
    const before = fileStamp(f);
    await writeFile(f, Buffer.concat([readFileSync(f), Buffer.from('edited')]));
    assert.notEqual(fileStamp(f), before);
    const r = await cli('roughcut');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Changed: sc2_sh2: was/);
  });

  it('records nothing if a person decided on the rough cut while it rendered', async () => {
    const { dir, cli, unit, approve, opts } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    const u = (await unit())!;
    await rm(join(dir, ...u.file!.uri.split('/')));
    // The file is missing, so the same cut renders again; meanwhile the person approves what they watched.
    let approved = false;
    const slow: RoughRunner = async (cmd, args) => {
      if (!approved) { approved = true; await approve(ROUGHCUT_ID); }
      return opts.rough.run(cmd, args);
    };
    const r = await run(['roughcut', '--project', dir], { ...opts, rough: { ...opts.rough, run: slow } });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /the rough cut changed while it rendered \(it was pending-review, .*; it is now approved, .*\): nothing was recorded/);
    const after = (await unit())!;
    assert.equal(after.status, 'approved', 'the person\'s decision stands');
    assert.ok(!after.comments.some((c) => c.author === 'agent' && c.text.startsWith('Revised:')));
  });

  it('lock and send-back take no --fps (a stray frame rate would void a good lock)', async () => {
    const { cli } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    for (const cmd of ['lock', 'send-back']) {
      const r = await cli(cmd, '--fps', '25');
      assert.equal(r.code, 2);
      assert.match(r.out, /takes no --fps/);
    }
  });

  it('a lock note by someone not in people[] does not lock; "lock picture!" counts', () => {
    const base = { format: 'akuko', schema_version: 1, project: { slug: 'x', title: 'X', profile: 'film', created_at: '2026-12-01T00:00:00Z' }, scenes: [], shots: [], bible: {}, people: [{ id: 'ada', name: 'Ada', role: 'approver' }] };
    const unitOf = (author: string) => ({ id: ROUGHCUT_ID, kind: 'timeline', stage: 'assemble', status: 'approved', tags: [ROUGHCUT_ID, 'cut:00000000000000aa'], comments: [{ ts: '2026-12-02T00:00:00Z', stage: 'assemble', author, text: 'lock picture · cut 00000000000000aa', decision: '00000000-0000-4000-8000-000000000002' }], file: { uri: 'cut/rough/roughcut-00000000000000aa.mp4', mime: 'video/mp4' } });
    assert.equal(roughCutStatus(AkukoProjectSchema.parse({ ...base, assets: [unitOf('bo')] }), '00000000000000aa').lock, undefined);
    assert.equal(roughCutStatus(AkukoProjectSchema.parse({ ...base, assets: [unitOf('ada')] }), '00000000000000aa').locked, true);
    const p = AkukoProjectSchema.parse({ ...base, assets: [{ ...unitOf('ada'), comments: [] }] });
    assert.equal(lockDecision(p, roughCutStatus(p, '00000000000000aa'), { said: 'Lock picture!', by: 'ada' }).action, 'note');
  });

  it('a part\'s cache key follows the ffmpeg arguments that make it', () => {
    const plan = { width: 1280, height: 720, fps: { num: 1, den: 24, label: '24' } } as unknown as Parameters<typeof partKey>[0];
    const seg = { n: 1, shot: 'sc1_sh1', at: 0, frames: 48, source: 'keyframe', keyframe: { asset: 'k', uri: 'board/k.png' } } as unknown as RoughSegment;
    const st = { size: 10, mtimeMs: 1 };
    assert.equal(partKey(plan, seg, st), partKey(plan, { ...seg }, st));
    assert.notEqual(partKey(plan, seg, st), partKey({ ...plan, width: 1920, height: 1080 } as typeof plan, seg, st), 'another frame size');
    assert.notEqual(partKey(plan, seg, st), partKey(plan, { ...seg, move: { from_scale: 1, to_scale: 1.1, x: 0, y: 0, ease: 'ease-in-out' } } as RoughSegment, st), 'a move changes the filters');
    assert.notEqual(partKey(plan, seg, st), partKey(plan, seg, { size: 11, mtimeMs: 1 }), 'another input file');
  });
});

describe('roughcut: a cut that cannot be read never clears a lock', () => {
  it('the master moved away (a drive unplugged): lock and roughcut clear nothing, and the lock is back with the master', async () => {
    const { cli, approve, unit, masterPath } = await setup({ master: true });
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    assert.equal((await cli('lock', '--said', LOCK_REPLY)).code, 0);
    const away = `${masterPath!}.away`;
    await rename(masterPath!, away);
    const status = await cli('lock');
    assert.equal(status.code, 0, status.out);
    assert.match(status.out, /Picture lock status cannot be checked: .*master.*\. The lock is kept as it is; nothing was cleared\./);
    assert.doesNotMatch(status.out, /Picture lock cleared|Picture is not locked/);
    const render = await cli('roughcut');
    assert.equal(render.code, 2, render.out);
    assert.match(render.out, /nothing was cleared/);
    const again = await cli('lock', '--said', LOCK_REPLY);
    assert.equal(again.code, 1, 'no lock is recorded on a cut that cannot be read');
    assert.ok(!(await unit())!.comments.some((c) => c.text.startsWith('Picture lock cleared')), 'no clear was written');
    await rename(away, masterPath!);
    assert.match((await cli('lock')).out, /Picture is LOCKED/);
  });

  it('roughcut takes no --fps while a picture lock is recorded', async () => {
    const { cli, approve } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    assert.equal((await cli('lock', '--said', LOCK_REPLY)).code, 0);
    const r = await cli('roughcut', '--fps', '25');
    assert.equal(r.code, 2);
    assert.match(r.out, /takes no --fps other than the project's own \(project\.fps is not set\) while a picture lock is recorded/);
    assert.match((await cli('lock')).out, /Picture is LOCKED/);
  });

  it('clears every lock that is not in force in one pass, so an older one never comes back', () => {
    const note = (id: string, digest: string, ts: string) => ({ ts, stage: 'assemble', author: 'you', text: `lock picture · cut ${digest}`, decision: id });
    const older = '00000000-0000-4000-8000-0000000000a1';
    const newer = '00000000-0000-4000-8000-0000000000a2';
    const p = AkukoProjectSchema.parse({
      format: 'akuko', schema_version: 1, project: { slug: 'x', title: 'X', profile: 'film', created_at: '2026-12-01T00:00:00Z' }, scenes: [], shots: [], bible: {},
      assets: [{ id: ROUGHCUT_ID, kind: 'timeline', stage: 'assemble', status: 'approved', tags: [ROUGHCUT_ID, 'cut:00000000000000aa'], comments: [note(older, '00000000000000bb', '2026-12-02T00:00:00Z'), note(newer, '00000000000000aa', '2026-12-03T00:00:00Z')], file: { uri: 'cut/rough/roughcut-00000000000000aa.mp4', mime: 'video/mp4' } }],
    });
    const now = roughCutStatus(p, '00000000000000aa');
    assert.equal(now.locked, true);
    assert.deepEqual(now.voidLocks.map((v) => v.lock.decision), [older], 'the older, hand-written lock is void');
    const changed = roughCutStatus(p, '00000000000000cc');
    assert.deepEqual(changed.voidLocks.map((v) => v.lock.decision).sort(), [older, newer]);
    const c = clearLock(p, changed, [], new Date('2026-12-04T00:00:00Z'));
    assert.equal(c.project.assets[0]!.comments.filter((x) => x.text.startsWith('Picture lock cleared')).length, 2);
    for (const d of ['00000000000000aa', '00000000000000bb', '00000000000000cc']) {
      const s = roughCutStatus(c.project, d);
      assert.equal(s.locked, false, `nothing comes back in force on ${d}`);
      assert.equal(s.clearDue, false);
    }
  });

  it('prunes a .partial part only once it is an hour old', async () => {
    const { dir, cli } = await setup();
    const parts = join(dir, 'cut', 'rough', 'parts');
    await mkdir(parts, { recursive: true });
    await writeFile(join(parts, 'fresh.partial'), 'in flight');
    await writeFile(join(parts, 'old.partial'), 'left behind');
    const old = new Date(Date.now() - 2 * 3600_000);
    await utimes(join(parts, 'old.partial'), old, old);
    assert.equal((await cli('roughcut')).code, 0);
    assert.ok(existsSync(join(parts, 'fresh.partial')), 'another render\'s copy in flight is left alone');
    assert.ok(!existsSync(join(parts, 'old.partial')));
  });
});

describe('roughcut: dry runs and the project frame rate', () => {
  it('a dry run names each lock it would clear, an older one too, while the latest stays in force', async () => {
    const { dir, cli, approve, state, unit } = await setup();
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    assert.equal((await cli('lock', '--said', LOCK_REPLY)).code, 0);
    // An older lock written by hand on another cut.
    const p = await state();
    const older = '00000000-0000-4000-8000-0000000000b1';
    p.assets.find((a) => a.id === ROUGHCUT_ID)!.comments.unshift({ ts: '2026-01-01T00:00:00Z', stage: 'assemble', author: 'you', text: 'lock picture · cut 00000000000000bb', decision: older });
    await createLocalHost({ projectDir: dir }).writeState(AkukoProjectSchema.parse(p));
    const before = (await unit())!.comments.length;
    const dry = await cli('lock', '--dry-run');
    assert.equal(dry.code, 0, dry.out);
    assert.ok(dry.out.includes(`Would write on the rough cut: picture lock cleared (lock ${older}): the cut changed after it was locked.`), dry.out);
    assert.doesNotMatch(dry.out, /undefined/);
    assert.match(dry.out, /Picture is LOCKED/);
    assert.equal((await unit())!.comments.length, before, 'a dry run writes nothing');
  });

  it('roughcut --fps at the project\'s own frame rate is allowed while picture is locked; another is refused', async () => {
    const { dir, cli, approve, state } = await setup();
    const p = await state();
    p.project.fps = '24';
    await createLocalHost({ projectDir: dir }).writeState(AkukoProjectSchema.parse(p));
    assert.equal((await cli('roughcut')).code, 0);
    await approve(ROUGHCUT_ID);
    assert.equal((await cli('lock', '--said', LOCK_REPLY)).code, 0);
    const same = await cli('roughcut', '--fps', '24');
    assert.equal(same.code, 0, same.out);
    assert.match(same.out, /nothing to render/);
    assert.match(same.out, /Picture is LOCKED/);
    const other = await cli('roughcut', '--fps', '25');
    assert.equal(other.code, 2);
    assert.match((await cli('lock')).out, /Picture is LOCKED/);
  });
});
