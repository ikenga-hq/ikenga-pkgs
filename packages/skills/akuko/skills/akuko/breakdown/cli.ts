/**
 * akuko — command line for the intake and breakdown steps (hosts B and C).
 *
 *   node --experimental-strip-types breakdown/cli.ts <command> --project <dir> [options]
 *
 *   new     --title <t> [--logline <l>] [--source <credit>] [--runtime <s>] [--profile film|music-video] [--tools <a,b,…>]
 *           create <dir>/akuko.json (refuses to overwrite one)
 *   intake  --route screenplay|adapt|direct|import
 *           record script/source.md (+ script/screenplay.fountain) and put intake in review;
 *           `import` needs no source text (optional --film-script <md>, --sheet <file>)
 *   intake  --route song --master <wav> --lyrics <lrc|txt> [--song-map <txt>]
 *           [--grid <json> | --bpm <n> [--first-bar <s>] [--meter <n>]] [--start-tc <tc>] [--hash]
 *           music video: record the master (the clock), the beat grid (audio/beat-grid.json; from
 *           studio-beat-detect unless --grid or --bpm gives it by hand) and the timed lyrics
 *   plan    [--proposal <file.json>]
 *           music video: print the sections and the shots the song will be cut into; writes nothing
 *   import  --sheet <xlsx|csv> [--lines <quotes.csv>] [--film-script <md>] [--master <wav>] [--mapping <json>]
 *           [--cards-dir <dir>] [--clips-dir <dir>] [--tokens <csv>] [--lighting <csv>] [--fps <n>] [--start-tc <tc>]
 *           [--hash] [--title <t>] [--dry-run]
 *           turn an existing shot list into the breakdown (breakdown/import/); re-running updates by sheet id
 *   apply   --proposal <file.json>
 *           write the breakdown from the agent's proposal; a project that already has shots is left alone
 *           (music video: the proposal is optional, and the cuts come from the beat grid)
 *   tag     [--prose]
 *           add missing [[sc<N>_sh<M>]] notes to a tagged copy, script/screenplay.tagged.fountain (or
 *           script/source.tagged.md with --prose); the approved script itself is never written
 *   lint
 *           check the shots (and the tags in the script); exit 1 on errors
 *
 * Everything goes through the local host adapter (`hosts/local.ts`). On host A
 * (no durable folder) import the functions from `apply.ts` / `tags.ts` /
 * `lint.ts` instead and pass the project read from the artifact database.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { detectHostRecord } from '../setup/host-record.ts';
import { createLocalHost, writeFileAtomic } from '../hosts/local.ts';
import { applyBreakdown, ProposalError, tagScriptCopy, taggedPathFor, withTaggedCopy } from './apply.ts';
import { completeIntake, createProject, SCREENPLAY_PATH, SOURCE_PATH, type IntakeRoute } from './intake.ts';
import { formatIssues, hasErrors, isImported, lintShots, lintSheetIdsInScript, lintTags } from './lint.ts';
import { cardResolver, clipResolver, describeMaster, formatSummary, importSheet, ImportError, loadCsvTable, loadSheet, projectUri, resolveMapping, type MappingOverride } from './import/index.ts';
import { FpsSchema, type AkukoProject } from '../schema/akuko-project.ts';
import { BEAT_GRID_URI, fromBeatDetect, gridFromTempo, parseBeatGrid, parseLyrics, parseSongMap, readBeatGrid, runBeatDetect, writeBeatGrid, type BeatGrid } from '../audio/beat-grid.ts';
import { applySongBreakdown, completeSongIntake, formatPlan, gridFileProblem, isSongProject, lintSong, planFor, snappedSections, SongProposalSchema } from './song.ts';

export interface CliResult { code: number; out: string }

function flags(argv: string[]): { cmd: string; opt: Map<string, string | true> } {
  const [cmd = '', ...rest] = argv;
  const opt = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) continue;
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) { opt.set(a.slice(2), next); i++; } else opt.set(a.slice(2), true);
  }
  return { cmd, opt };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

export async function run(argv: string[], now: () => Date = () => new Date()): Promise<CliResult> {
  const { cmd, opt } = flags(argv);
  const dir = str(opt.get('project'));
  if (!dir) return { code: 2, out: 'akuko: --project <folder> is required.' };
  const host = createLocalHost({ projectDir: dir, now });
  const path = (rel: string) => join(dir, ...rel.split('/'));
  const out: string[] = [];

  /** Music video intake: the master, the beat grid and the timed lyrics (breakdown/song.ts). */
  const songIntake = async (project: AkukoProject): Promise<CliResult> => {
    const masterFile = str(opt.get('master'));
    const lyricsFile = str(opt.get('lyrics'));
    if (!masterFile || !lyricsFile) return { code: 2, out: 'akuko: --master <wav> and --lyrics <lrc|txt> are required for the song route.' };
    const master = await describeMaster(dir, masterFile, { startTc: str(opt.get('start-tc')), hash: opt.has('hash') });
    const mapFile = str(opt.get('song-map'));
    const sections = mapFile !== undefined ? parseSongMap(await readFile(mapFile, 'utf8'), master.duration_s) : undefined;
    const gridFile = str(opt.get('grid'));
    const bpm = str(opt.get('bpm'));
    // A grid already stored (perhaps corrected by hand) is kept unless the person asks for a new one.
    const stored = gridFile === undefined && bpm === undefined && !opt.has('redetect') ? await readBeatGrid(dir, master.duration_s) : undefined;
    let grid: BeatGrid;
    let how: string;
    if (stored !== undefined) {
      grid = sections ? parseBeatGrid({ ...stored, sections }, master.duration_s) : stored;
      how = `kept from ${BEAT_GRID_URI} (--redetect, --bpm or --grid to replace it)`;
    } else if (gridFile !== undefined) {
      const g = parseBeatGrid(JSON.parse(await readFile(gridFile, 'utf8')), master.duration_s);
      grid = sections ? parseBeatGrid({ ...g, sections }, master.duration_s) : g;
      how = `from ${gridFile}`;
    } else if (bpm !== undefined) {
      const first = str(opt.get('first-bar'));
      const meter = str(opt.get('meter'));
      grid = gridFromTempo({ bpm: Number(bpm), durationS: master.duration_s, ...(first !== undefined && { firstBarS: Number(first) }), ...(meter !== undefined && { meter: Number(meter) }), ...(sections && { sections }) });
      how = `by hand at ${bpm} bpm`;
    } else {
      const meter = str(opt.get('meter'));
      const r = runBeatDetect(masterFile, { ...(meter !== undefined && { meter: Number(meter) }) });
      if (!r.ok) return { code: 1, out: `${r.message}\nNothing written.` };
      grid = fromBeatDetect(r.analysis, { durationS: master.duration_s, ...(sections && { sections }) });
      how = 'by studio-beat-detect (librosa)';
    }
    // Lines end at the sections as the cut snaps them, so none crosses a scene.
    const lyrics = parseLyrics(await readFile(lyricsFile, 'utf8'), { durationS: master.duration_s, sections: snappedSections(grid, master.duration_s) });
    // The stored grid is only replaced once the whole intake is known to be good.
    const next = completeSongIntake(project, { master, grid, lyrics, lyricsUri: projectUri(dir, lyricsFile), now });
    const changed = await writeBeatGrid(dir, grid);
    await host.writeState(next);
    const bars = grid.downbeats_s.length;
    return { code: 0, out: [
      `Intake recorded (route: song). Master ${master.duration_s.toFixed(2)} s; beat grid ${how}: ${grid.bpm} bpm, ${bars} bars, ${grid.sections.length} section${grid.sections.length === 1 ? '' : 's'} (${grid.sections.map((x) => x.label).join(', ')}); ${lyrics.length} lyric line${lyrics.length === 1 ? '' : 's'}.`,
      `The lyrics and the beat grid are waiting for review; breakdown opens when they are approved.${changed ? '' : ' (The stored grid was already this one.)'}`,
    ].join('\n') };
  };

  /** Music video breakdown: plan, apply, lint (tag has nothing to do: shots are placed by time). */
  const songBreakdown = async (project: AkukoProject): Promise<CliResult> => {
    if (cmd === 'tag') return { code: 0, out: 'Nothing to tag: a music video\'s shots are placed by time on the master, not by script paragraphs.' };
    const grid = await readBeatGrid(dir, project.audio.master?.duration_s);
    if (!grid) return { code: 1, out: 'akuko: this music video has no beat grid yet; run intake --route song first.' };
    // The grid the cut uses must be the one a person reviewed at intake.
    const problem = gridFileProblem(project, await readFile(path(BEAT_GRID_URI), 'utf8'));
    if (problem) return { code: 1, out: `akuko: ${problem}. Nothing written.` };
    if (cmd === 'lint') {
      const issues = lintSong(project, grid);
      return { code: hasErrors(issues) ? 1 : 0, out: formatIssues(issues) };
    }
    const file = str(opt.get('proposal'));
    const input = file !== undefined ? JSON.parse(await readFile(file, 'utf8')) as unknown : {};
    if (cmd === 'plan') {
      const parsed = SongProposalSchema.safeParse(input);
      if (!parsed.success) return { code: 1, out: `akuko: the proposal is not usable: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
      return { code: 0, out: formatPlan(planFor(project, grid, parsed.data)) };
    }
    const r = applySongBreakdown(project, grid, input, { now });
    if (r.skipped) return { code: 0, out: `Nothing created: ${r.reason}.` };
    if (hasErrors(r.lint)) return { code: 1, out: `Nothing written. Fix these and apply again:\n${formatIssues(r.lint)}` };
    await host.writeState(r.project);
    const c = r.created;
    const total = r.project.shots.reduce((t, s) => t + (s.duration_s ?? 0), 0);
    out.push(`Wrote ${c.scenes} sections as scenes and ${c.shots} shots on the bars (${total.toFixed(2)} s); checklist: ${c.characters} characters, ${c.locations} locations, ${c.styles} styles. All are waiting for review.`);
    if (r.lint.length > 0) out.push(formatIssues(r.lint));
    return { code: 0, out: out.join('\n') };
  };

  try {
    if (cmd === 'new') {
      const title = str(opt.get('title'));
      if (!title) return { code: 2, out: 'akuko: --title is required.' };
      if (existsSync(host.projectFile)) return { code: 1, out: `akuko: ${host.projectFile} already exists; not overwriting it.` };
      const runtime = str(opt.get('runtime'));
      const profile = str(opt.get('profile'));
      if (profile !== undefined && (!/^[a-z0-9-]+$/.test(profile) || !existsSync(fileURLToPath(new URL(`../profiles/${profile}/profile.json`, import.meta.url))))) {
        return { code: 2, out: `akuko: there is no "${profile}" profile (profiles/<name>/profile.json); use film or music-video.` };
      }
      const p = createProject({
        title,
        now,
        ...(str(opt.get('logline')) !== undefined && { logline: str(opt.get('logline'))! }),
        ...(str(opt.get('source')) !== undefined && { source: str(opt.get('source'))! }),
        ...(runtime !== undefined && { runtime_s: Number(runtime) }),
        ...(str(opt.get('profile')) !== undefined && { profile: str(opt.get('profile'))! }),
      });
      await mkdir(dirname(host.projectFile), { recursive: true });
      await host.writeState({ ...p, host: detectHostRecord(str(opt.get('tools'))?.split(',').filter(Boolean)) });
      return { code: 0, out: `Created ${host.projectFile} (${p.project.slug}).` };
    }

    if (cmd === 'import') {
      const sheet = str(opt.get('sheet'));
      if (!sheet) return { code: 2, out: 'akuko: --sheet <xlsx|csv> is required.' };
      const dry = opt.has('dry-run');
      const mappingFile = str(opt.get('mapping'));
      const mapping = resolveMapping(mappingFile ? (JSON.parse(await readFile(mappingFile, 'utf8')) as MappingOverride) : undefined);
      let project = existsSync(host.projectFile)
        ? await host.readState()
        : createProject({ title: str(opt.get('title')) ?? basename(resolve(dir)), now });
      const files = await loadSheet(sheet, mapping, { tokensCsv: str(opt.get('tokens')), lightingCsv: str(opt.get('lighting')) });
      const linesFile = str(opt.get('lines'));
      const scriptFile = str(opt.get('film-script'));
      const masterFile = str(opt.get('master'));
      const cardsDir = str(opt.get('cards-dir'));
      const fpsArg = str(opt.get('fps'));
      if (fpsArg !== undefined && !FpsSchema.safeParse(fpsArg).success) return { code: 2, out: `akuko: --fps must be one of ${FpsSchema.options.join(', ')}.` };
      const r = importSheet(project, {
        ...files,
        mapping,
        ...(linesFile !== undefined && { lines: await loadCsvTable(linesFile), clipUri: clipResolver(dir, linesFile, str(opt.get('clips-dir'))) }),
        ...(scriptFile !== undefined && { filmScript: { uri: projectUri(dir, scriptFile), text: await readFile(scriptFile, 'utf8') } }),
        ...(masterFile !== undefined && { master: await describeMaster(dir, masterFile, { startTc: str(opt.get('start-tc')), hash: opt.has('hash') }) }),
        ...(fpsArg !== undefined && { fps: fpsArg as '24' }),
        sheetFile: { uri: projectUri(dir, sheet), mime: /\.csv$/i.test(sheet) ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        cardFile: cardResolver(dir, cardsDir, mapping.cards.files),
      }, { now });
      const text = formatSummary(r, { dryRun: dry });
      if (r.integrity.length > 0) return { code: 1, out: `${text}
Nothing written.` };
      if (dry) return { code: 0, out: text };
      project = { ...r.project, host: project.host ?? detectHostRecord(str(opt.get('tools'))?.split(',').filter(Boolean)) };
      await mkdir(dirname(host.projectFile), { recursive: true });
      await host.writeState(project);
      return { code: 0, out: `${text}
Wrote ${host.projectFile}. Every unit is waiting for review; nothing is approved.` };
    }

    const project = await host.readState();

    if (cmd === 'intake' && str(opt.get('route')) === 'song') return await songIntake(project);

    if (isSongProject(project) && (cmd === 'plan' || cmd === 'apply' || cmd === 'lint' || cmd === 'tag')) return await songBreakdown(project);

    if (cmd === 'intake') {
      const route = str(opt.get('route')) as IntakeRoute | undefined;
      if (route !== 'screenplay' && route !== 'adapt' && route !== 'direct' && route !== 'import') {
        return { code: 2, out: 'akuko: --route must be screenplay, adapt, direct, import or song.' };
      }
      if (route === 'import') {
        const script = str(opt.get('film-script'));
        const sheet = str(opt.get('sheet'));
        await host.writeState(completeIntake(project, {
          route, now,
          ...(script !== undefined && { sourceUri: projectUri(dir, script) }),
          ...(sheet !== undefined && { sheetUri: projectUri(dir, sheet), sheetMime: /\.csv$/i.test(sheet) ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        }));
        return { code: 0, out: 'Intake recorded (route: import); intake is waiting for review. Import the shot list with the import command.' };
      }
      if (!existsSync(path(SOURCE_PATH))) return { code: 1, out: `akuko: write ${SOURCE_PATH} first.` };
      if (route !== 'direct' && !existsSync(path(SCREENPLAY_PATH))) return { code: 1, out: `akuko: write ${SCREENPLAY_PATH} first.` };
      await host.writeState(completeIntake(project, { route, now }));
      return { code: 0, out: `Intake recorded (route: ${route}); intake is waiting for review.` };
    }

    if (cmd === 'apply') {
      const file = str(opt.get('proposal'));
      if (!file) return { code: 2, out: 'akuko: --proposal <file.json> is required.' };
      const r = applyBreakdown(project, JSON.parse(await readFile(file, 'utf8')) as unknown, { now });
      if (r.skipped) return { code: 0, out: `Nothing created: ${r.reason}.` };
      if (hasErrors(r.lint)) {
        return { code: 1, out: `Nothing written. Fix these and apply again:\n${formatIssues(r.lint)}` };
      }
      await host.writeState(r.project);
      const c = r.created;
      out.push(`Wrote ${c.scenes} scenes, ${c.beats} beats, ${c.shots} shots; checklist: ${c.characters} characters, ${c.locations} locations, ${c.styles} styles. All are waiting for review.`);
      if (r.lint.length > 0) out.push(formatIssues(r.lint));
      return { code: 0, out: out.join('\n') };
    }

    if (cmd === 'lint' && project.shots.some(isImported)) {
      // Imported shots (WP-25): the script holds no shot tags, so the check is that each sheet id is named in the film script.
      const script = project.script.source !== undefined ? path(project.script.source) : undefined;
      const text = script !== undefined && existsSync(script) ? await readFile(script, 'utf8') : undefined;
      const issues = [...lintShots(project), ...(text !== undefined ? lintSheetIdsInScript(project, text) : [])];
      return { code: hasErrors(issues) ? 1 : 0, out: formatIssues(issues) };
    }

    if (cmd === 'tag' || cmd === 'lint') {
      const prose = opt.has('prose') || project.script.screenplay === undefined;
      const rel = prose ? (project.script.source ?? SOURCE_PATH) : (project.script.screenplay ?? SCREENPLAY_PATH);
      const file = path(rel);
      const text = existsSync(file) ? await readFile(file, 'utf8') : undefined;
      // The approved script is never written: tags go into a derived copy (B-3, lib/state.md §1).
      const taggedRel = project.script.tagged ?? taggedPathFor(rel);
      const copyFile = path(taggedRel);
      const copy = existsSync(copyFile) ? await readFile(copyFile, 'utf8') : undefined;
      if (cmd === 'tag') {
        if (text === undefined) return { code: 1, out: `akuko: ${rel} not found.` };
        const r = tagScriptCopy(project, text, copy, { prose });
        if (r.text !== copy) {
          await mkdir(dirname(copyFile), { recursive: true });
          await writeFileAtomic(copyFile, r.text);
        }
        const next = withTaggedCopy(project, taggedRel);
        if (next !== project) await host.writeState(next);
        out.push(`Tagged ${r.tagged.length}, already tagged ${r.alreadyTagged.length}, left untagged ${r.unplaced.length}, conflicts ${r.conflicts.length}.`);
        out.push(`Tags are in ${taggedRel}; the approved ${rel} is unchanged.${r.rebuilt ? ' The earlier tagged copy no longer matched the approved script, so it was rebuilt from it.' : ''}`);
        for (const u of r.unplaced) out.push(`  untagged ${u.shotId}: ${u.reason}`);
        for (const c of r.conflicts) out.push(`  conflict ${c.shotId}: tagged at line ${c.line} but matches line ${c.matchedLine}; left as is`);
        return { code: 0, out: out.join('\n') };
      }
      const tagged = copy ?? text;
      const issues = [...lintShots(project), ...(tagged !== undefined ? lintTags(project, tagged, { prose }) : [])];
      return { code: hasErrors(issues) ? 1 : 0, out: formatIssues(issues) };
    }

    return { code: 2, out: 'akuko: command must be new, intake, import, plan, apply, tag or lint.' };
  } catch (err) {
    if (err instanceof ProposalError) return { code: 1, out: err.message };
    const msg = err instanceof Error ? err.message : String(err);
    return { code: 1, out: msg.startsWith('akuko: ') ? msg : `akuko: ${msg}` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const r = await run(process.argv.slice(2));
  console.log(r.out);
  process.exitCode = r.code;
}
