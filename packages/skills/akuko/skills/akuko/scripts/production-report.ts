#!/usr/bin/env node
// akuko — one-page production report from a project's metrics.
//
//   node --experimental-strip-types scripts/production-report.ts --project <dir> [--out <file.html>] [--host A|B|C] [--json]
//
// Reads <dir>/akuko.json and <dir>/metrics.jsonl, first bringing the metrics up to
// date from the ledger, the folded decisions and the stage states (best effort: a
// read-only metrics file never fails this). Writes <dir>/production-report.html
// (or --out) and prints the numbers as JSON with --json. Roles only, no names.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AkukoProjectSchema, type AkukoProject } from '../schema/akuko-project.ts';
import { finishedSeconds, missingEvents, readMetrics, summarize, syncMetrics, type MetricsSummary } from '../lib/metrics.ts';

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const money = (n: number | null, cur: string): string => (n === null ? 'n/a' : `${n.toFixed(2)} ${cur}`);
const fixed = (n: number | null, d = 2): string => (n === null ? 'n/a' : n.toFixed(d));

/** The report page: self-contained HTML, no scripts, no external requests. */
export function renderReport(s: MetricsSummary, meta: { title: string; currency: string; cap: number | null }): string {
  const stageRows = s.stages.map((r) => `<tr><td>${esc(r.stage)}</td><td class="n">${r.before_metrics ? 'n/a' : fixed(r.hours)}</td><td class="n">${r.runs}</td><td>${r.before_metrics ? 'before metrics' : r.open ? 'open' : 'closed'}</td></tr>`).join('');
  const unitRows = s.units.map((u) => `<tr><td>${esc(u.unit)}</td><td class="n">${u.rounds}</td><td class="n">${u.revisions}</td><td>${u.approved ? 'approved' : 'waiting'}</td></tr>`).join('');
  const renderRows = s.renders.map((r) => `<tr><td>${esc(r.what)}</td><td class="n">${r.count}</td><td class="n">${fixed(r.seconds, 1)}</td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(meta.title)} - production report</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}
h1{font-size:1.4rem;margin:0}h2{font-size:1.05rem;margin:1.6rem 0 .4rem}p.sub{color:#666;margin:.2rem 0 1rem}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.6rem}
.tile{border:1px solid #ccc;border-radius:6px;padding:.6rem .8rem}.tile b{display:block;font-size:1.3rem}.tile span{color:#555;font-size:.85rem}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.3rem .5rem;border-bottom:1px solid #ddd}td.n,th.n{text-align:right}
</style></head><body>
<h1>${esc(meta.title)}</h1>
<p class="sub">Production report${s.as_of ? `, as of ${esc(s.as_of)}` : ''}. Roles only; no personal data.</p>
<div class="tiles">
<div class="tile"><b>${money(s.usd_per_finished_minute, meta.currency)}</b><span>cost per finished minute</span></div>
<div class="tile"><b>${money(s.total_usd, meta.currency)}</b><span>committed spend (incl. failed calls)${meta.cap !== null ? ` of ${money(meta.cap, meta.currency)} cap` : ''}</span></div>
<div class="tile"><b>${fixed(s.finished_minutes)}</b><span>finished minutes</span></div>
<div class="tile"><b>${fixed(s.avg_rounds)}</b><span>review rounds per unit</span></div>
<div class="tile"><b>${s.regenerations}</b><span>regenerations (calls beyond the first per unit)</span></div>
<div class="tile"><b>${s.cap_hits}</b><span>cap hits</span></div>
</div>
<h2>Hours per stage</h2>
<table><tr><th>Stage</th><th class="n">Hours</th><th class="n">Runs</th><th>State</th></tr>${stageRows || '<tr><td colspan="4">No stage times recorded.</td></tr>'}</table>
<h2>Review rounds per unit</h2>
<table><tr><th>Unit</th><th class="n">Rounds</th><th class="n">Send-backs</th><th>Status</th></tr>${unitRows || '<tr><td colspan="4">No decisions recorded.</td></tr>'}</table>
<h2>Renders</h2>
<table><tr><th>Kind</th><th class="n">Count</th><th class="n">Seconds</th></tr>${renderRows || '<tr><td colspan="3">No renders recorded.</td></tr>'}</table>
<p class="sub">${s.spend_events} paid calls, ${s.declined} spend requests declined.</p>
</body></html>
`;
}

export async function main(argv: string[]): Promise<number> {
  const opt: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) opt[a.slice(2)] = a === '--json' ? 'true' : argv[++i] ?? '';
  }
  const dir = opt.project;
  if (!dir) { console.error('usage: production-report.ts --project <dir> [--out <file.html>] [--host A|B|C] [--json]'); return 2; }
  const project: AkukoProject = AkukoProjectSchema.parse(JSON.parse(readFileSync(join(dir, 'akuko.json'), 'utf8')));
  const host = (['A', 'B', 'C'].includes(opt.host ?? '') ? opt.host : 'B') as 'A' | 'B' | 'C';
  await syncMetrics(dir, project, { host }); // best effort; a read-only file leaves the report to the merge below
  const { events } = await readMetrics(dir);
  const merged = [...events, ...missingEvents(project, events, { host })]; // covers a metrics file that could not be written
  const summary = summarize(merged, { finishedSeconds: finishedSeconds(project) });
  const out = resolve(opt.out ?? join(dir, 'production-report.html'));
  writeFileSync(out, renderReport(summary, { title: project.project.title ?? 'Project', currency: project.budget?.currency ?? 'USD', cap: project.budget?.cap ?? null }));
  console.log(opt.json ? JSON.stringify({ out, ...summary }, null, 2) : out);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
