---
name: status
description: Report where the project stands and whose move it is.
domain: content
ux_mode: silent
run:
  kind: chat_prompt
  prompt: |
    Load actions/status.md from the akuko skill and follow it.
    Run host detection first (lib/hosts.md) and obey the review and spend rules in SKILL.md.
triggers:
  - kind: manual
depends_on: []
requires_capabilities:
  - fs
  - chat
---

# action: `status` — report where the project stands and whose move it is

**Loaded when**: the user asks "where are we" or runs `/akuko status`.

**Reads first**: `../lib/state.md`, `../lib/hosts.md`.

Read-only: it never writes `akuko.json` and never folds (folding writes; `review` and the producing actions do it). The one exception is `--report`, which writes a report file and appends to `metrics.jsonl` (below), never to `akuko.json`.

## What it reports

Detect the host, read the project with `readState()` (on A: ArtifactData `get` `akuko/project`), and read the decision store without folding (`readDecisions()`; on A, ArtifactData `list` `decisions`). Then report, all **derived from the data**, never typed:

1. **Your move**: the same counts a conforming view shows (`../views/contract.md` §3):
   - shots `pending-review`;
   - spend decisions waiting (`pending_spend` `awaiting-approval`);
   - other units waiting (assets `pending-review`, plus bible entries `pending-review` with no asset refs);
   - units `needs-rework` (back with akuko).
2. **Decisions waiting to be folded**: decisions in the store whose ids are not in `akuko.json.decisions[]`. Count them and say "run `/akuko review` to apply them".
3. **Not applied**: comments starting `Not applied:` and approvals that didn't take (a job still `awaiting-approval` whose latest decision is an `approve-spend`). Say why, from the comment or the spend gate.
4. **Stages**: each stage's state and the current stage. When `motion` is `locked` and the shots carry parts, also run `node --experimental-strip-types ../motion/cli.ts parts --project <folder>` (free, read-only) and report which parts are open for motion and what each waits for: a part can pilot its clips and lip-syncs ahead of the film (`./motion.md` §Piloting one part first). Its progress is on its units, not on the stage.
5. **Money**, exactly, never rounded:
   - the cap, spent, sunk and in flight (`ledgerSummary()`);
   - each waiting job's estimate;
   - **what is left if you approve** them.

   If `budget` is null, say no paid step can run until `/akuko setup` sets a cap.
6. **Next step**: the first of: review the waiting units, decide the spend, run `/akuko review` for unfolded decisions, revise what was sent back, or the next stage's action.

Only when the person asks "how much will it cost" or "what is left to spend": run `../setup/estimate.ts` (see `./setup.md` §Whole-film estimate) and report its low / likely / high exactly, with its warnings. It is free and read-only.

## `status --report` — the production report

Hosts B and C only (it needs the project folder; on host A say it isn't available there). Run:

```
node --experimental-strip-types ../scripts/production-report.ts --project <folder> [--out <file.html>] [--json]
```

It brings `<folder>/metrics.jsonl` up to date from the spend ledger, the folded decisions and the stage states, then writes a one-page `production-report.html` beside `akuko.json`: **cost per finished minute**, hours per stage, review rounds per unit, regenerations and cap hits. Say the file's path and read out the tiles; never retype numbers from memory.

- `metrics.jsonl` is append-only, one event per line (`../lib/metrics.ts`): stage start and end, decisions with their round, spend, renders. It holds a unit id, a verdict and a round, never a person's name. It stays out of `akuko.json`.
- Writing metrics never blocks or fails an action. If the file can't be written (read-only, locked), the report is still produced from the project and you say the log wasn't updated.
- `decisions/cli.ts fold` (not `fold-file`) also syncs metrics after a fold. To log something no ledger or fold implies (a cap refusal, a render's length): `node --experimental-strip-types ../lib/metrics.ts record <folder> spend --job <id> --usd 0 --capped` (or `render --what roughcut|preview|export --seconds <n>`).
- Finished minutes: the latest `export` render when there is one; otherwise the shots whose final picture is approved (`<shot>_clip` for a shot that wants a clip, else `<shot>_keyframe`), by their lengths. A shot's own approval is its sketch, not a finished picture.
- Regenerations are provider calls beyond the first for the same unit and stage (retries, and re-renders after a send-back under a new job). Spend is committed spend, failed calls included. A stage first seen already approved shows "before metrics", not 0 hours.
- Pass `--host A|B|C` to record the host on stage events (default B).

## Rules it inherits

- Detect the host first; read the project only through the host adapter (`../hosts/`).
- Never writes, never folds.
