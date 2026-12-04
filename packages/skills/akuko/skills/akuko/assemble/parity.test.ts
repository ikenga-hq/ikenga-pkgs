// The rough cut and the Resolve export put every shot and card on the same frame.
//
// Each test writes the real export (handoff/write.ts, FCPXML 1.8) of a project folder, reads the timeline back with
// a strict XML reader, and lays it out frame by frame: who owns frame f (a shot, a card, or nobody). The rough cut is
// planned the way `assemble rough` / `assemble roughcut` plan it (cli.ts#planCut) and laid out the same way. The two
// must agree on every frame, and on the film's length.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AkukoProject } from '../schema/akuko-project.ts';
import { buildMasterProject } from '../handoff/__fixtures__/master.ts';
import { buildExportProject } from '../handoff/__fixtures__/project.ts';
import { parseXml, type XmlNode } from '../handoff/__fixtures__/xml.ts';
import { localPath, writeExport } from '../handoff/write.ts';
import type { ExportPlan } from '../handoff/plan.ts';
import { parseFcpTime } from '../handoff/timecode.ts';
import { buildMusicVideo } from './__fixtures__/music-video.ts';
import { planCut } from './cli.ts';
import type { RoughPlan } from './rough.ts';

const roots: string[] = [];
const scratch = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'akuko-parity-')); roots.push(d); return d; };
after(async () => { for (const r of roots) await rm(r, { recursive: true, force: true }); });

const find = (n: XmlNode, name: string): XmlNode | undefined => (n.name === name ? n : n.children.map((c) => find(c, name)).find((x) => x !== undefined));

/**
 * Who a spine element shows, read from the XML alone: a clip or still by its media (`ref` resolved through
 * `<resources>`: the asset's name is the media file's stem, `<n>_<shot>[_still|_lipsync]` or `<card id>`), a gap by its
 * name (`<shot or card label> (gap)`). A card's sheet label stands for the card. '' is a gap with no shot.
 */
function ownerOf(project: AkukoProject): (el: XmlNode, assets: Map<string, string>) => string {
  const safe = (x: string): string => x.replace(/[^A-Za-z0-9_-]/g, '_');
  const ids = new Map<string, string>();
  for (const s of project.shots) ids.set(safe(s.id), s.id);
  for (const a of project.assets) {
    if (a.kind !== 'card') continue;
    ids.set(safe(a.id), a.id);
    if (a.source?.id) ids.set(safe(a.source.id), a.id);
  }
  const known = (x: string, what: string): string => {
    const id = ids.get(x);
    assert.ok(id !== undefined, `${what} "${x}" names no shot or card in the project`);
    return id!;
  };
  return (el, assets) => {
    if (el.name === 'gap') {
      const label = el.attrs.name!.replace(/ \(gap\)$/, '');
      return label === '' ? '' : known(safe(label), 'gap');
    }
    const stem = assets.get(el.attrs.ref!);
    assert.ok(stem !== undefined, `spine element ${el.attrs.name} refers to no asset`);
    if (ids.has(stem!)) return ids.get(stem!)!;
    const m = /^\d+_(.+?)(?:_still|_lipsync)?$/.exec(stem!);
    assert.ok(m, `media "${stem}" is not named <n>_<shot>`);
    return known(m![1]!, 'media');
  };
}

/** The FCPXML timeline, frame by frame: the owner of each frame (shot id, card asset id, '' for a gap with no shot). */
function fcpxmlFrames(xml: string, project: AkukoProject, fps: ExportPlan['fps']): string[] {
  const root = parseXml(xml);
  const assets = new Map(find(root, 'resources')!.children.filter((c) => c.name === 'asset').map((a) => [a.attrs.id!, a.attrs.name!] as const));
  const seq = find(root, 'sequence')!;
  const start = parseFcpTime(seq.attrs.tcStart!, fps);
  const total = parseFcpTime(seq.attrs.duration!, fps);
  const spine = find(seq, 'spine')!.children.filter((c) => ['asset-clip', 'video', 'gap'].includes(c.name));
  const owner = ownerOf(project);
  const owners = new Array<string>(total).fill('?');
  let cursor = 0;
  spine.forEach((el, i) => {
    const at = parseFcpTime(el.attrs.offset!, fps) - start;
    const frames = parseFcpTime(el.attrs.duration!, fps);
    assert.equal(at, cursor, `spine element ${i} starts where the one before ends`);
    // A gap after a file that ends early is named by the same shot or card, so its frames go to that slot's owner
    // (the rough cut holds the file's last frame there).
    const who = owner(el, assets);
    for (let f = at; f < at + frames; f++) owners[f] = who;
    cursor = at + frames;
  });
  assert.equal(cursor, total, 'the spine fills the sequence');
  return owners;
}

/** The rough cut, frame by frame, the same way. */
function roughFrames(plan: RoughPlan): string[] {
  const owners = new Array<string>(plan.totalFrames).fill('?');
  let cursor = 0;
  for (const s of plan.segments) {
    assert.equal(s.at, cursor, `segment ${s.n} starts where the one before ends`);
    for (let f = s.at; f < s.at + s.frames; f++) owners[f] = s.card?.asset ?? s.shot;
    cursor = s.at + s.frames;
  }
  assert.equal(cursor, plan.totalFrames, 'the segments fill the cut');
  return owners;
}

/** Each owner's frame ranges, for a readable failure. */
function spans(owners: string[]): Map<string, string> {
  const m = new Map<string, [number, number][]>();
  owners.forEach((o, f) => {
    const list = m.get(o) ?? [];
    const last = list[list.length - 1];
    if (last && last[1] === f) last[1] = f + 1;
    else list.push([f, f + 1]);
    m.set(o, list);
  });
  return new Map([...m].map(([k, v]) => [k || '(gap)', v.map(([a, b]) => `${a}-${b}`).join(',')]));
}

async function compare(project: AkukoProject, dir: string): Promise<{ rough: RoughPlan; exportPlan: ExportPlan; owners: string[] }> {
  const out = join(await scratch(), 'export');
  const r = await writeExport({ project, projectDir: dir, outDir: out, moves: 'keyframes' });
  const xml = readFileSync(join(out, 'timeline.fcpxml'), 'utf8');
  const { plan: rough } = await planCut(project, (uri) => localPath(dir, uri), dir, undefined);
  assert.equal(find(parseXml(xml), 'spine')!.children.filter((c) => ['asset-clip', 'video', 'gap'].includes(c.name)).length, r.plan.video.length, 'one spine element per picture event');
  const fcp = fcpxmlFrames(xml, project, r.plan.fps);
  const cut = roughFrames(rough);
  assert.equal(cut.length, fcp.length, `the film's length: rough cut ${cut.length} frames, FCPXML ${fcp.length}`);
  assert.deepEqual(spans(cut), spans(fcp), 'every shot and card covers the same frames in the rough cut and in the FCPXML');
  assert.deepEqual(cut, fcp);
  return { rough, exportPlan: r.plan, owners: cut };
}

describe('rough cut vs FCPXML: every shot and card on the same frame', () => {
  it('the export\'s master-clock fixture: a card, a lip-sync, a still with a move, a scene gap, a pending card', async () => {
    const { project, dir } = await buildMasterProject(await scratch());
    const { rough, owners } = await compare(project, dir);
    assert.equal(rough.mode, 'master');
    assert.equal(owners.length, 240);
    assert.deepEqual(rough.segments.filter((s) => s.source === 'card').map((s) => [s.card!.asset, s.at, s.frames]), [['card_S01-007', 0, 24]], 'the approved card, as the export places it');
    const lip = rough.segments.find((s) => s.lipsync)!;
    assert.equal(lip.shot, 'S01-010', 'the approved lip-sync is cut in where the export places it');
    assert.ok(!rough.segments.some((s) => s.card?.asset === 'card_P2-CARD'), 'a card waiting for review is left out');
    assert.match(rough.leftOut.map((l) => l.what).join(' '), /card card_P2-CARD/);
  });

  it('a synthetic 3-minute music video at 23.976: overlaps, a card inside a shot, a removed row, past the end, short and long clips', async () => {
    const { project, dir } = await buildMusicVideo(await scratch());
    const { rough, exportPlan, owners } = await compare(project, dir);
    assert.equal(rough.fps.label, '23.976');
    assert.equal(owners.length, exportPlan.totalFrames);
    assert.ok(owners.length > 4300, `about 3 minutes of frames (${owners.length})`);
    // The edge cases are really there (or the test would prove nothing).
    const cards = rough.segments.filter((s) => s.source === 'card').map((s) => s.card!.asset);
    assert.deepEqual([...new Set(cards)].sort(), ['card_C-001', 'card_P2-001', 'card_T-001']);
    const split = project.shots[14]!.id;
    assert.ok(rough.segments.filter((s) => s.shot === split).length >= 1, 'the shot around the part card is in the cut');
    assert.ok(owners.indexOf('card_P2-001') > owners.indexOf(split), 'the part card sits inside that shot');
    assert.ok(rough.segments.some((s) => s.lipsync) && rough.segments.some((s) => s.moveSpan), 'lip-syncs with the key frame held around them');
    assert.ok(rough.segments.some((s) => (s.clip?.holdFrames ?? 0) > 0), 'a short clip holds its last frame where the export leaves a gap');
    assert.ok(rough.segments.some((s) => (s.clip?.trimFrames ?? 0) > 0), 'a long clip is cut at its slot');
    assert.ok(!owners.includes('S99-020'), 'the row removed from the sheet is in neither');
    assert.ok(!owners.includes('S99-010'), 'the shot with no film time is in neither');
    assert.match(rough.warnings.join(' '), /overlap/);
    assert.ok(owners.includes(''), 'gaps between sections stay gaps');

    // Without the end credits, the last shot runs past the end of the master: both cut it at the master's last frame.
    const last = project.shots.filter((x) => x.film && !x.source?.removed_at).at(-1)!;
    assert.ok(last.film!.out_s > 180, 'the last shot in the fixture runs past the master');
    const noCredits = { ...project, assets: project.assets.filter((a) => a.id !== 'card_C-001') };
    const { rough: r2, exportPlan: e2, owners: o2 } = await compare(noCredits, dir);
    assert.equal(o2.length, e2.totalFrames);
    assert.equal(o2.length, owners.length, 'the film is as long as the master either way');
    assert.equal(o2[o2.length - 1], last.id, 'the last shot holds the last frame');
    const seg = r2.segments.filter((x) => x.shot === last.id).at(-1)!;
    assert.equal(seg.at + seg.frames, r2.totalFrames, 'and stops there');
  });

  it('without a master: shots end to end by their length, the same frames as the export', async () => {
    const dir = await scratch();
    const project = await buildExportProject(dir);
    const { rough } = await compare(project, dir);
    assert.equal(rough.mode, 'shots');
  });

  // The export without a master still places a shot whose sheet row was removed (on the master clock it does not);
  // the rough cut leaves it out, as on the master clock. Kept as a known difference until the export skips it too.
  it('without a master, a row removed from the sheet', { todo: 'the export without a master still places removed rows' }, async () => {
    const dir = await scratch();
    const project = await buildExportProject(dir);
    const s = project.shots[2]!;
    s.source = { kind: 'sheet', id: s.id.replace(/_/g, '-'), row: 4, removed_at: '2026-11-30T09:00:00Z' };
    const { owners } = await compare(project, dir);
    assert.ok(!owners.includes(s.id));
  });
});
