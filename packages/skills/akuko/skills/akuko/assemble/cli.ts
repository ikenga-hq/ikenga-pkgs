/**
 * akuko — command line for `assemble`. Free: no provider, no spend.
 *
 *   node --experimental-strip-types assemble/cli.ts preview --project <folder> [--out <file.mp4>] [--fps 24] [--dry-run]
 *   node --experimental-strip-types assemble/cli.ts preview --state <akuko.json> --media <folder> [--out <file.mp4>] ...
 *   node --experimental-strip-types assemble/cli.ts rough --project <folder> [--out <file.mp4>] [--fps 24] [--dry-run]
 *        [--music <file> [--music-offset <s>]] [--room-tone <file>] [--sfx <file>@<shot id>]... [--no-project-beds]
 *   node --experimental-strip-types assemble/cli.ts roughcut --project <folder> [--fps 24] [--dry-run] [--anyway]
 *   node --experimental-strip-types assemble/cli.ts send-back --project <folder> --shot <shot or card id> --text "<their words>" [--unit <id>] [--by <person>]
 *   node --experimental-strip-types assemble/cli.ts lock --project <folder> [--said "lock picture"] [--by <person>] [--via "<how>"]
 *
 *   preview   an animatic preview: each approved key frame held for its shot's length, in film order, with a
 *             gentle move only where the shot asks for one; black where a key frame is not approved yet. Writes
 *             one silent MP4 when ffmpeg is available (default `<project>/cut/preview/animatic-preview.mp4`).
 *             It is never a review unit and records nothing in the project.
 *   --state / --media   host A (claude.ai): the project read from the board's database and saved to a file, and
 *             a folder holding the downloaded key frames, each named `<asset id>.<ext>` or by its file name.
 *   rough     a rough cut with sound: each shot's approved clip (conformed to the shot: cut if longer, last frame
 *             held if shorter), else its approved key frame (held, with its gentle move), else black; approved
 *             voice-over takes at each shot's start + 0.1 s; the project's approved music (ducked under the voice)
 *             and effects where their placement says. On the master clock, shots and cards sit where the export
 *             places them. Flags override: --music replaces the project's music, --sfx adds effects, --room-tone
 *             adds room tone, --no-project-beds lays none of the project's. Default `<project>/cut/rough/rough-cut.mp4`.
 *             Never a review unit; writes nothing to akuko.json.
 *   roughcut  the rough cut as a review unit (hosts B and C): the project's own cut, as `rough` makes it without
 *             flags, rendered to `<project>/cut/rough/roughcut-<cut>.mp4` and recorded as the unit `roughcut`
 *             (stage assemble) at pending-review. Only a person approves it. Parts that did not change since the
 *             last render are reused. Refuses to replace a rough cut that is waiting for review or approved.
 *   send-back the person's send-back of one shot (or card) from the rough cut, in their words: the picture unit the
 *             cut shows for it goes back to its own stage, and the rough cut waits until it is approved again.
 *   lock      picture lock: without --said, where the rough cut and the lock stand, and the exact reply to ask
 *             for; with --said "lock picture" (the person's exact words), records it on the approved rough cut.
 *   --dry-run  print the plan only (and, for roughcut, what would happen); nothing is written.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AkukoProjectSchema, type AkukoProject } from '../schema/akuko-project.ts';
import { createLocalHost } from '../hosts/local.ts';
import { localPath, masterPath } from '../handoff/write.ts';
import { probeFile } from '../handoff/probe.ts';
import { fpsForMasterProject } from '../handoff/master.ts';
import { HandoffError, parseFps } from '../handoff/timecode.ts';
import { recordChat } from '../review/flags.ts';
import { describePreview, planPreview, renderPreview, type RenderPreviewOptions } from './preview.ts';
import {
  LOCK_REPLY, ROUGHCUT_DIR, ROUGHCUT_ID, ROUGHCUT_NOTICE, RoughCutError, clearLock, cutChanges, cutDigest, cutSummary, describeLock, describeRough, fileStamp, roughCutUnit,
  lockDecision, manifestUri, markWaiting, planRoughCut, recordRender, renderRough, renderUri, renderVerdict, roughCutStatus, sendBackDecisions,
  type RenderRoughOptions, type RoughCutManifest, type RoughOptions, type RoughPlan,
} from './rough.ts';

export interface CliResult { code: number; out: string }

function flags(argv: string[]): { cmd: string; opt: Map<string, string | true>; all: Map<string, string[]> } {
  const [cmd = '', ...rest] = argv;
  const opt = new Map<string, string | true>();
  const all = new Map<string, string[]>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) continue;
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      opt.set(a.slice(2), next);
      all.set(a.slice(2), [...(all.get(a.slice(2)) ?? []), next]);
      i++;
    } else opt.set(a.slice(2), true);
  }
  return { cmd, opt, all };
}
const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

/** Host A: find a downloaded key frame in `media` by its asset id (`sc1_sh1_keyframe.png`) or by the uri's file name. */
function mediaResolver(media: string, assetOf: Map<string, string>): (uri: string) => string | undefined {
  const names = existsSync(media) ? readdirSync(media) : [];
  return (uri) => {
    const id = assetOf.get(uri);
    const byId = id !== undefined ? names.find((n) => basename(n, extname(n)) === id) : undefined;
    const byName = names.find((n) => n === basename(uri.split('?')[0] ?? uri));
    const hit = byId ?? byName;
    return hit !== undefined ? join(media, hit) : undefined;
  };
}

type RoughRun = Pick<RenderRoughOptions, 'available' | 'run' | 'ffmpeg' | 'versionText'>;
type RunOptions = Pick<RenderPreviewOptions, 'available' | 'run' | 'ffmpeg'> & { rough?: RoughRun; now?: () => Date };

/** The person's bed flags for `rough`: files are checked here, so a typo stops before anything renders. */
function bedsFrom(opt: Map<string, string | true>, all: Map<string, string[]>): Pick<RoughOptions, 'music' | 'roomTone' | 'sfx'> | string {
  const out: Pick<RoughOptions, 'music' | 'roomTone' | 'sfx'> = {};
  const file = (v: string): string | undefined => (existsSync(resolve(v)) ? resolve(v) : undefined);
  const music = str(opt.get('music'));
  if (music !== undefined) {
    const f = file(music);
    if (!f) return `akuko: --music ${music}: file not found.`;
    const off = str(opt.get('music-offset'));
    const offsetS = off === undefined ? 0 : Number(off);
    if (!(Number.isFinite(offsetS) && offsetS >= 0)) return `akuko: --music-offset must be seconds (0 or more) into the music file, not "${off}".`;
    out.music = { file: f, ...(offsetS > 0 ? { offsetS } : {}) };
  } else if (opt.has('music-offset')) return 'akuko: --music-offset needs --music <file>.';
  const room = str(opt.get('room-tone'));
  if (room !== undefined) {
    const f = file(room);
    if (!f) return `akuko: --room-tone ${room}: file not found.`;
    out.roomTone = { file: f };
  }
  for (const v of all.get('sfx') ?? []) {
    const at = v.lastIndexOf('@');
    if (at <= 0 || at === v.length - 1) return `akuko: --sfx takes <file>@<shot id>, e.g. door.wav@sc2_sh1 (got "${v}").`;
    const f = file(v.slice(0, at));
    if (!f) return `akuko: --sfx ${v.slice(0, at)}: file not found.`;
    (out.sfx ??= []).push({ file: f, shot: v.slice(at + 1) });
  }
  return out;
}

/**
 * Plan the rough cut of `project` as it stands: the frame rate, the master on disk, and the lengths of the approved
 * picture and voice files (read from their headers; unreadable is unknown). `extra` adds the bed flags (`rough`).
 */
export async function planCut(project: AkukoProject, pathOf0: (uri: string) => string | undefined, dir: string | undefined, fpsFlag: string | undefined, extra: Partial<RoughOptions> = {}): Promise<{ plan: RoughPlan; pathOf: (uri: string) => string | undefined }> {
  const fps = fpsForMasterProject(project, fpsFlag);
  const master = project.audio.master;
  let pathOf = pathOf0;
  if (master) {
    const mp = dir ? masterPath(dir, master.uri) : pathOf0(master.uri);
    pathOf = (uri) => (uri === master.uri ? mp : pathOf0(uri));
  }
  const onDisk = (uri: string): boolean => { const p = pathOf(uri); return p !== undefined && existsSync(p); };
  const lengths = new Map<string, number>();
  const kinds = new Set(['clip', 'lipsync', 'card', 'vo']);
  const uris = project.assets.filter((a) => kinds.has(a.kind) && a.status === 'approved' && a.file).map((a) => a.file!.uri);
  for (const uri of uris) {
    const p = pathOf(uri);
    if (p === undefined || !existsSync(p)) continue;
    const pr = await probeFile(p, (x) => readFile(x));
    if (pr.durationS !== undefined) lengths.set(uri, pr.durationS);
  }
  const plan = await planRoughCut(project, {
    fps,
    exists: onDisk,
    lengthOf: (uri) => lengths.get(uri),
    ...(master ? { masterExists: onDisk(master.uri) } : {}),
    ...extra,
  });
  return { plan, pathOf };
}

const readManifest = (dir: string, digest: string | undefined): string[] | undefined => {
  if (!digest) return undefined;
  const f = localPath(dir, manifestUri(digest));
  if (!f || !existsSync(f)) return undefined;
  try {
    return (JSON.parse(readFileSync(f, 'utf8')) as RoughCutManifest).summary;
  } catch {
    return undefined;
  }
};

export async function run(argv: string[], opts: RunOptions = {}): Promise<CliResult> {
  const { cmd, opt, all } = flags(argv);
  const { rough: roughOpts, now: nowOf, ...previewOpts } = opts;
  const now = nowOf ?? (() => new Date());
  if (!['preview', 'rough', 'roughcut', 'send-back', 'lock'].includes(cmd)) return { code: 2, out: 'akuko: command must be preview, rough, roughcut, send-back or lock.' };
  const dir = str(opt.get('project'));
  const stateFile = str(opt.get('state'));
  const unitCmd = cmd === 'roughcut' || cmd === 'send-back' || cmd === 'lock';
  if (unitCmd && !dir) return { code: 2, out: `akuko: ${cmd} needs --project <folder>: the reviewable rough cut and picture lock are built for hosts B and C (on claude.ai, use rough for a cut to watch).` };
  // The cut a lock or send-back is about is the project's own: another frame rate would be another cut, and would void
  // (and clear) a lock that is still good.
  if ((cmd === 'lock' || cmd === 'send-back') && opt.has('fps')) return { code: 2, out: `akuko: ${cmd} takes no --fps: it works on the project's own cut, at the project's frame rate.` };
  if (!dir && !stateFile) return { code: 2, out: 'akuko: --project <folder> (or --state <akuko.json> --media <folder> on claude.ai) is required.' };
  try {
    let project: AkukoProject;
    let pathOf: (uri: string) => string | undefined;
    const host = dir ? createLocalHost({ projectDir: dir }) : undefined;
    if (host) {
      project = await host.readState();
      pathOf = (uri) => localPath(dir!, uri);
    } else {
      project = AkukoProjectSchema.parse(JSON.parse(await readFile(stateFile!, 'utf8')));
      const media = str(opt.get('media'));
      if (!media) return { code: 2, out: `akuko: --media <folder> (the downloaded ${cmd === 'rough' ? 'clips, key frames and takes' : 'key frames'}) is required with --state.` };
      const assetOf = new Map(project.assets.filter((a) => a.file).map((a) => [a.file!.uri, a.id]));
      pathOf = mediaResolver(media, assetOf);
    }
    const onDisk = (uri: string): boolean => { const p = pathOf(uri); return p !== undefined && existsSync(p); };

    if (cmd === 'preview') {
      const fps = parseFps(str(opt.get('fps')));
      const plan = planPreview(project, { fps, exists: onDisk });
      const text = describePreview(plan);
      if (opt.has('dry-run')) return { code: 0, out: text };
      const out = str(opt.get('out')) ?? (dir ? join(dir, 'cut', 'preview', 'animatic-preview.mp4') : resolve('animatic-preview.mp4'));
      const r = await renderPreview(plan, { out, pathOf, ...previewOpts });
      if (r.status === 'no-ffmpeg') return { code: 0, out: `${text}\n${r.message}` };
      return { code: 0, out: `${text}\nWrote ${r.out} (${Number(r.seconds.toFixed(3))} s).` };
    }

    if (cmd === 'rough') {
      const beds = bedsFrom(opt, all);
      if (typeof beds === 'string') return { code: 2, out: beds };
      const { plan, pathOf: withMaster } = await planCut(project, pathOf, dir, str(opt.get('fps')), { ...beds, ...(opt.has('no-project-beds') ? { projectBeds: false } : {}) });
      const text = describeRough(plan);
      if (opt.has('dry-run')) return { code: plan.problems.length > 0 ? 2 : 0, out: text };
      const out = str(opt.get('out')) ?? (dir ? join(dir, 'cut', 'rough', 'rough-cut.mp4') : resolve('rough-cut.mp4'));
      const r = await renderRough(plan, { out, pathOf: withMaster, ...(roughOpts ?? {}) });
      if (r.status === 'no-ffmpeg') return { code: 0, out: `${text}\n${r.message}` };
      const loud = r.lufs !== undefined ? ` Measured loudness: ${r.lufs} LUFS integrated.` : plan.audio.length > 0 ? ' The loudness could not be measured.' : ' Silent.';
      return { code: 0, out: `${text}\nWrote ${r.out} (${Number(r.seconds.toFixed(3))} s).${loud}` };
    }

    // ── the review unit and picture lock (hosts B and C) ──────────────────
    const projectDir = dir!;
    const { plan, pathOf: withMaster } = await planCut(project, pathOf, projectDir, str(opt.get('fps')));
    // Every file the cut is made of is stamped; one that is missing or cannot be read (a drive unplugged, a file held
    // open) makes the cut unknown, not changed.
    const unreadable = new Set<string>();
    const summary = cutSummary(project, plan, (uri) => {
      const f = withMaster(uri) ?? uri;
      const st = existsSync(f) ? fileStamp(f) : undefined;
      if (st === undefined) unreadable.add(uri);
      return st;
    });
    const digest = cutDigest(summary);
    let status = roughCutStatus(project, digest);
    const unknown = [...plan.problems, ...[...unreadable].map((u) => `${u} cannot be read`)];
    const uncheckable = unknown.length > 0 ? `Picture lock status cannot be checked: ${unknown.join('; ')}.` : undefined;
    // An --fps that is the project's own frame rate changes nothing; any other (or any, when project.fps is unset) would
    // make another cut than the one a recorded lock is on.
    const fpsFlag = str(opt.get('fps'));
    const ownFps = project.project.fps;
    const otherFps = opt.has('fps') && (fpsFlag === undefined || ownFps === undefined || parseFps(fpsFlag).label !== parseFps(ownFps).label);
    if (cmd === 'roughcut' && otherFps && (status.locked || status.voidLocks.length > 0)) {
      return { code: 2, out: `akuko: roughcut takes no --fps other than the project's own${ownFps ? ` (${ownFps})` : ' (project.fps is not set)'} while a picture lock is recorded: the lock is on the project's own cut, and another frame rate would be another cut.` };
    }
    const changes = status.rendered && status.rendered !== digest ? cutChanges(readManifest(projectDir, status.rendered), summary) : [];
    const lines: string[] = [];
    const dry = opt.has('dry-run');

    // A lock no longer in force is said so on the unit, whatever was asked (not in a dry run), but only when every file
    // the cut is made of could be read: otherwise the lock is left exactly as it is.
    const lockUnknown = uncheckable !== undefined && status.lock !== undefined;
    if (lockUnknown) lines.push(`${uncheckable} The lock is kept as it is; nothing was cleared.`);
    else if (status.clearDue) {
      if (dry) lines.push(...status.voidLocks.map(({ lock, why }) => `Would write on the rough cut: picture lock cleared (lock ${lock.decision}): ${why}.`));
      else {
        const c = clearLock(project, status, changes, now());
        project = c.project;
        await host!.writeState(project);
        status = roughCutStatus(project, digest);
        lines.push(c.text!);
      }
    }

    if (cmd === 'lock') {
      const text = describeRough(plan, ROUGHCUT_NOTICE);
      const said = str(opt.get('said'));
      const where = status.unit ? `The rough cut (${ROUGHCUT_ID}) is ${status.unit.status}, showing cut ${status.rendered ?? '(none)'}; the cut is now ${digest}${status.current ? ' (the same)' : ''}.` : 'There is no rough cut yet: run assemble roughcut.';
      if (said === undefined) {
        const ready = status.unit?.status === 'approved' && status.current && !status.locked;
        const ask = ready ? `To lock picture, ask the person; only their exact reply "${LOCK_REPLY}" counts. Then: assemble/cli.ts lock --project <folder> --said "<their reply>" [--by <person>] [--via "<how>"].` : '';
        return { code: 0, out: [text, ...lines, where, lockUnknown ? '' : describeLock(status), uncheckable ? '' : ask].filter(Boolean).join('\n') };
      }
      if (uncheckable) return { code: 1, out: [text, ...lines, ...(lockUnknown ? [] : [uncheckable]), 'Picture is locked only on a cut whose files can all be read: fix that first. Nothing was recorded.'].join('\n') };
      const by = str(opt.get('by'));
      const via = str(opt.get('via'));
      const at = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
      const d = lockDecision(project, status, { said, ...(by ? { by } : {}), ...(via ? { via } : {}), at });
      if (dry) return { code: 0, out: [...lines, where, `Would record: ${JSON.stringify(d)}`].join('\n') };
      const r = await recordChat(project, [d], { dir: projectDir });
      const after = roughCutStatus(await createLocalHost({ projectDir }).readState(), digest);
      return { code: 0, out: [...lines, `Recorded the person's words as decision ${d.id} (note on ${ROUGHCUT_ID}; ${String((r as { appended_to?: string }).appended_to ?? 'decisions.jsonl')}).`, describeLock(after)].join('\n') };
    }

    if (cmd === 'send-back') {
      const shot = str(opt.get('shot'));
      if (!shot) return { code: 2, out: 'akuko: send-back needs --shot <shot or card id> and --text "<the person\'s words>".' };
      const unit = str(opt.get('unit'));
      const by = str(opt.get('by'));
      const { decisions, unit: picture } = sendBackDecisions(project, plan, { shot, ...(str(opt.get('text')) !== undefined ? { text: str(opt.get('text'))! } : {}), ...(unit ? { unit } : {}), ...(by ? { by } : {}), at: new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z') });
      if (dry) return { code: 0, out: [...lines, `Would record: ${decisions.map((d) => `request-changes on ${d.unit} (${d.stage})`).join(' and ')}.`].join('\n') };
      await recordChat(project, decisions, { dir: projectDir });
      const h = createLocalHost({ projectDir });
      const folded = await h.readState();
      await h.writeState(markWaiting(folded, [picture]));
      const back = folded.assets.find((a) => a.id === picture);
      return { code: 0, out: [...lines, `Sent back ${picture} to its stage (${back?.stage}, now ${back?.status}) and the rough cut (now ${folded.assets.find((a) => a.id === ROUGHCUT_ID)?.status}), in the person's words. The rough cut is re-rendered once ${picture} is approved again; only its span is rendered anew.`].join('\n') };
    }

    // roughcut
    const text = describeRough(plan, ROUGHCUT_NOTICE);
    if (plan.problems.length > 0) return { code: 2, out: [text, ...lines].join('\n') };
    if (uncheckable) return { code: 2, out: [text, ...lines, ...(lockUnknown ? [] : [uncheckable]), 'Nothing was rendered: every file the cut is made of must be readable.'].join('\n') };
    const file = status.unit?.file ? localPath(projectDir, status.unit.file.uri) : undefined;
    const verdict = renderVerdict(status, { fileOnDisk: file !== undefined && existsSync(file), anyway: opt.has('anyway'), changes });
    lines.push(verdict.message, ...(lockUnknown ? [] : [describeLock(status)]));
    if (!verdict.go) return { code: verdict.code === 'up-to-date' ? 0 : 1, out: [text, ...lines].join('\n') };
    if (dry) return { code: 0, out: [text, ...lines, `Would render ${renderUri(digest)} and record ${ROUGHCUT_ID} at pending-review.`].join('\n') };
    const out = localPath(projectDir, renderUri(digest))!;
    const r = await renderRough(plan, { out, pathOf: withMaster, partsDir: join(projectDir, ...ROUGHCUT_DIR.split('/'), 'parts'), ...(roughOpts ?? {}) });
    if (r.status === 'no-ffmpeg') return { code: 0, out: [text, ...lines, r.message, 'Nothing was recorded in the project.'].join('\n') };
    const manifest: RoughCutManifest = { format: 'akuko-roughcut', digest, rendered_at: now().toISOString(), summary };
    const mf = localPath(projectDir, manifestUri(digest))!;
    await mkdir(join(mf, '..'), { recursive: true });
    await writeFile(mf, `${JSON.stringify(manifest, null, 2)}\n`);
    // Read again: the render took a while, and the project may have moved on (a fold) in the meantime. If the rough cut
    // itself changed (a person approved it or sent it back, or another render recorded one), the verdict above no
    // longer holds: record nothing and say so.
    const h = createLocalHost({ projectDir });
    const fresh = await h.readState();
    const was = status.unit;
    const is = roughCutUnit(fresh);
    const sig = (u: typeof was) => (u ? `${u.status}|${u.file?.uri ?? ''}|${u.tags.filter((t) => t.startsWith('cut:')).join(',')}` : 'none');
    if (sig(was) !== sig(is)) {
      return { code: 1, out: [text, ...lines, `Wrote ${r.out}, but the rough cut changed while it rendered (it was ${was ? `${was.status}, ${was.file?.uri ?? 'no file'}` : 'not there'}; it is now ${is ? `${is.status}, ${is.file?.uri ?? 'no file'}` : 'not there'}): nothing was recorded. Run assemble roughcut again to see where it stands.`].join('\n') };
    }
    const recorded = recordRender(fresh, { digest, seconds: r.seconds, kind: verdict.kind, changes, parts: r.parts, plan, ...(status.unit?.file && status.unit.file.uri !== renderUri(digest) ? { previous: status.unit.file.uri } : {}) }, now());
    await h.writeState(recorded);
    const loud = r.lufs !== undefined ? ` Measured loudness: ${r.lufs} LUFS integrated.` : plan.audio.length > 0 ? ' The loudness could not be measured.' : ' Silent.';
    const segs = r.parts.rendered.map((n) => plan.segments[n - 1]).map((s) => s?.shot || s?.card?.asset || 'gap');
    return {
      code: 0,
      out: [text, ...lines,
        `Wrote ${r.out} (${Number(r.seconds.toFixed(3))} s).${loud}`,
        `Rendered ${r.parts.rendered.length} part(s)${r.parts.reused ? ` (${[...new Set(segs)].join(', ')}); reused ${r.parts.reused} unchanged` : ''}.`,
        `Recorded ${ROUGHCUT_ID} (stage assemble) at ${recorded.assets.find((a) => a.id === ROUGHCUT_ID)!.status}: only a person approves it.`].join('\n'),
    };
  } catch (err) {
    if (err instanceof HandoffError) return { code: 2, out: `akuko: ${err.message}` };
    if (err instanceof RoughCutError) return { code: 1, out: `akuko: ${err.message} (${err.code})` };
    if (err instanceof Error && err.name === 'FlagError') return { code: 1, out: `akuko: ${err.message}` };
    return { code: 1, out: `akuko: ${err instanceof Error ? err.message : String(err)}` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const r = await run(process.argv.slice(2));
  console.log(r.out);
  process.exitCode = r.code;
}
