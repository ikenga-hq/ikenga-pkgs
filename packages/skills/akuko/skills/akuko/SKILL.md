---
name: akuko
description: |
  Take a short story, treatment or film script to a finished short film, one
  reviewed stage at a time: screenplay (Fountain), breakdown into scenes and
  shots, sketch board, character / location / style bibles, key frames,
  motion, sound, assembly and export. Works in Claude artifacts (claude.ai),
  Claude Code, and the Ikenga desktop app, detecting the host at the start of
  every action. Nothing is approved except by a person, and nothing paid runs
  without an estimate, a budget cap and an explicit OK. A music video for a
  finished song uses the same stages, cut on the song's bars.

  TRIGGER when the user wants to turn a story or script into a film, storyboard
  or animatic, or a song into a music video; mentions an `akuko.json` project; or runs any akuko action:
  setup / doctor / intake / breakdown / bible / board / keyframes / motion /
  sound / assemble / export / review / view / status.

  DO NOT TRIGGER for planning a film without making it (use groundwork's
  `film` profile), one-off image generation, or editing an existing video file.
allowed-tools: Read, Write, Edit, Bash, Glob, Grep, AskUserQuestion, Skill
---

# akuko — story to film, one reviewed stage at a time

**This file is a router.** Each action lives in its own file under `actions/`; load it on demand and follow it. Do not inline action behaviour here. Shared rules live in `lib/`:

- `lib/state.md` — the project file, stages, status transitions, decision folding. **Read it before anything that writes.**
- `lib/hosts.md` — host detection, what each host can do, the host adapter.
- `lib/spend.md` — the spend gate and cost ledger (WP-03). `lib/providers.md` — providers (WP-03).

The project format is `schema/akuko-project.ts` (`akuko.json`, JSON Schema in `schema/akuko-project.schema.json`).

---

## Every action starts the same way

1. **Detect the host** (`lib/hosts.md` §Detection): A claude-artifact · B local · C ikenga. Run `node --experimental-strip-types hosts/detect.ts --tools <your FULL tool list — every loaded and deferred tool name>`. If the output has a `warning`, or you are in any doubt, treat the host as **A** (artifact DB) and never create a project folder. Record the result in `akuko.json.host`.
2. **Read the project** through the host adapter (`readState()`); if there is none, route to `intake` (or `setup` if the person wants to configure first).
3. **Fold decisions** people made since the last run (`readDecisions()` → `lib/state.md` §Decision folding) before doing anything else.
4. Load the action file and follow it. Write the project only through `writeState()`; store files only through `storeAsset()`.

## Routing

| If the user says… | Load this | Owner |
|---|---|---|
| "set up akuko", "configure", "set a budget", "add my keys" | [`actions/setup.md`](actions/setup.md) | WP-08 |
| "check my setup", "what's missing", "doctor" | [`actions/doctor.md`](actions/doctor.md) | WP-08 |
| "make a film from this story / script", "start a project", "intake", "make a music video for this song", "here's my track and lyrics" | [`actions/intake.md`](actions/intake.md) (a song: §"The person brings a song", profile `music-video`) | WP-04 |
| "break it down", "shot list", "breakdown", "import a shot list", "cut the song into shots" | [`actions/breakdown.md`](actions/breakdown.md) (a music video: §"A music video") | WP-04 |
| "characters", "locations", "look / style", "bible" | [`actions/bible.md`](actions/bible.md) | WP-05 |
| "storyboard", "sketch board", "beat board", "board" | [`actions/board.md`](actions/board.md) | WP-21 |
| "key frames", "final panels", "keyframes", "continuity check" | [`actions/keyframes.md`](actions/keyframes.md) | WP-22 |
| "animate", "make the clips", "motion", "treatment", "camera moves" | [`actions/motion.md`](actions/motion.md) | WP-10 · WP-11 · WP-27 |
| "lip-sync", "make them say the line", "lipsync" | [`actions/lipsync.md`](actions/lipsync.md) | WP-28b |
| "voice-over", "music", "sound effects", "sound" | [`actions/sound.md`](actions/sound.md) | WP-12 |
| "animatic", "preview the film", "let me watch it", "rough cut", "assemble", "send this shot back", "lock picture" | [`actions/assemble.md`](actions/assemble.md) | B-11 (`preview` built) · `rough` built · `roughcut` review unit, `send-back` and picture lock (`lock`) built |
| "export", "send to Resolve", "give me a timeline" | [`actions/export.md`](actions/export.md) | WP-23 (Resolve handoff) |
| "I reviewed it", "apply my notes", "review" | [`actions/review.md`](actions/review.md) | WP-07a |
| "review in chat", "approve in chat", "go through what's waiting", "approve all the plates" | [`actions/review.md`](actions/review.md) §1b "Review in chat": loop `review/chat.ts next` → ask (exact replies) → `review/chat.ts decide` → next; a batch only via `review/chat.ts batch` (full list, one exact reply) | Approval by chat |
| "go through the flags", "address open flags", "next flag", "what did you flag" | [`actions/review.md`](actions/review.md) §3b "In chat": loop `review/flags.ts next` → ask (exact replies) → `review/flags.ts decide` → next, until done | AI quality flags |
| "show me …", "open the board", "view" | [`actions/view.md`](actions/view.md) | WP-07c |
| "where are we", "what's next", "status", "how much will it cost", "estimate" | [`actions/status.md`](actions/status.md) | WP-30 (whole-film estimate) |

Export hands the approved film to DaVinci Resolve as a timeline plus media. MP4 masters, cutdowns and a Canva deck are parked (plan Round 7): if asked for an MP4, say so and offer the handoff.

If nothing matches, run `status` and offer the next action it suggests. If an action file (or the route asked for) still says **Stub (WP-02)**, tell the person it is not built yet and stop — do not improvise it. An animatic is not improvised either: `assemble preview` is the built, free route for one (approved key frames timed to the shots, never a review unit, never saved to the project).

## Stages

`intake → breakdown → sketch → bible → keyframes → motion → sound → assemble → export` (0–8, `schema/akuko-project.ts#STAGES`; the film profile is `profiles/film/profile.json`, the music-video profile `profiles/music-video/profile.json`, with the same stages). A stage opens only when the stages before it are approved (`lib/state.md` §Stages).

## Review rules

These hold on every host and in every action and view:

1. **Only a person approves.** Actions move units to `pending-review`; only a person's decision moves a unit to `approved`. No action or view auto-approves or pre-ticks. A view may offer a **confirmed batch** (a whole part's shots, or everything waiting in the bible): the person opens it, reads the list of every unit and the count, and clicks Confirm; it then writes one ordinary approval per unit, all sharing one batch id, and one click undoes it (`views/contract.md` §4 "Batch approval"). A batch never includes a unit sent back or an asset with no file. In chat the same holds (`actions/review.md` §1b): the person approves one unit with the exact reply `approve <unit>`, or a confirmed batch you listed in full (`review/chat.ts batch`) with the one exact reply `approve all <N> <scope words>`; you record it with `review/chat.ts`, which checks the words. Never infer an approval or a batch from "yes", "ok" or "approve all", and never confirm one yourself.
2. **Never auto-advance past review.** Each stage ends at a review gate (Atelier `ux_mode: approve`): run, then pause on what was produced.
3. **One unit at a time** inside a stage: produce, show, wait — don't regenerate the whole stage because one shot was sent back.
4. **Decisions go through the decision format** (`Decision` in the schema), written by a review surface to the host's store. A view never edits `akuko.json` and never calls `writeState()`.
5. **Requested changes are honoured, then marked**: revise the unit, add a "Revised: …" comment, return it to `pending-review`.
6. **What you spot, you flag; the person decides.** A problem you see in a generation (anatomy, style drift, a logo the bible forbids, likeness, text, continuity) becomes a quality flag on the board (`review/flags.ts add`, `actions/review.md` §3b), not only a line in chat. A flag never changes a status and never sends, approves or pre-fills anything; only the person acts on it: on the board (**Send back with this**, **Dismiss**, **Note**) or by their exact reply in chat, which you record with `review/flags.ts decide`. Put each new flag to them in chat at once; never answer for them.

## Spend rules

1. **No paid call without an OK.** Every paid job (image, video, TTS) goes through the spend gate (`lib/spend.md`): show the estimate, the cap, what is spent and **what is left if you approve**, then wait for an explicit approval of that job.
2. **No cap, no spend.** If `akuko.json.budget` is null, refuse paid jobs and point to `setup`.
3. **Never exceed the cap** or a job's `approved_max`; stop and ask instead.
4. **Money is never hidden or rounded.** Every paid call is recorded in `ledger[]`, success or failure.
5. **Keys stay in the environment** (or the host's secret store) — never in `akuko.json`, a view, the artifact database, the ledger or a file the board can read, and never repeated back. On claude.ai (host A) a key is **pasted per chat**, and only when a paid direct call is about to run: probe the network first (`scripts/probe.ts`), tell the person the key will be visible in this chat's history, is used for this chat only and is never written anywhere, get "use my key for this chat", then set it only on that command's environment, reserve, save to the board, send (`lib/spend.md` §Host A, R-11).
6. **House rules come before money.** When the project has `rules`, every job is checked against them before the spend gate, and a breach is refused (`rules-breach`), naming the rule and the offending text or file. Report it and stop; never reword, drop a reference or edit the rules to get past it. Run `rules/cli.ts check` for a free preflight (`lib/state.md` §"Rules guard (WP-26)").
7. **A plan allowance is spend too.** A connected tool that uses the person's own plan allowance instead of money (Canva's monthly AI limit on claude.ai) gets an OK of every wave: the count, the service, that akuko can't see what is left, and the exact reply `approve <n> <service> generations`. Each generation goes in the ledger with zero money and a units count (`lib/spend.md` §Allowance).

## Hosts in one line each

- **A — claude-artifact (claude.ai):** Node and files only in a remote workspace that lasts one chat, so no durable project folder. The project lives in the board artifact's database; the agent reads and writes it with tool calls and runs the stage commands on a working copy. Generation through connected MCPs (e.g. Canva), manual prompt packages, and paid direct APIs with a key pasted for that chat (R-11, after a network probe); MP4 renders locally.
- **B — local (Claude Code):** `akuko.json` on disk, files in the project folder, all providers via env keys, HyperFrames + FFmpeg.
- **C — ikenga:** B plus the Ikenga bridge (and Studio when its MCP is connected); Studio owns render state.

Details and the capability evidence: `lib/hosts.md`.

## Files

```
SKILL.md              this router
actions/*.md          one file per action (Atelier frontmatter)
lib/state.md          project file rules, stages, transitions, decision folding
lib/hosts.md          host detection, capabilities, manual host check
hosts/types.ts        HostAdapter contract (G-HOST)
hosts/{claude-artifact,local,ikenga}.ts   one adapter per host
profiles/film/        the film profile
profiles/music-video/ the music-video profile (song sections as scenes, bars as shots)
audio/beat-grid.ts    the song's beat grid (studio-beat-detect or by hand), song map and timed lyrics
schema/               akuko.json format (G-SCHEMA)
```
