# akuko — project state

Every action reads this before it writes. The format itself is `../schema/akuko-project.ts` (`akuko.json`, one document per project); cross-references are checked by `../schema/integrity.ts`. This file says how actions **use** that state.

> **Sections are owned.** WP-02 pre-created every section so wave-2 packages fill only their own (R-13). Each section names its owner. Don't edit a section you don't own; add a short note under **Open questions** instead.

---

## Reading and writing the project

*Owner: WP-02.*

- Read and write only through the host adapter (`../hosts/`, `lib/hosts.md`): `readState()` validates against `AkukoProjectSchema`; `writeState()` validates again and refuses an invalid project. On B and C the write is atomic (temp file + rename).
- **Views never write the project.** They write decisions; actions fold them (§Decision folding).
- **Bytes never go in `akuko.json`.** `storeAsset()` stores the file and returns an `Asset` with `file.uri`; the action appends it to `assets[]` and calls `writeState()`.
- Record the host on every run: `host = toHostRecord(level, capabilities)` (`../hosts/detect.ts`).
- Set `project.updated_at` and each touched unit's `updated_at` when writing.
- Read–modify–write in one step: read, change, write. Don't hold a project across a pause for review — re-read after the person comes back.

Project folder (B and C; on A the same paths are asset names):

```
<project>/
  akuko.json                 project, stages, units, ledger, budget
  decisions.jsonl            decisions from local / Ikenga views (WP-07a)
  metrics.jsonl              append-only project metrics; production-report.html is its report
  script/   source.md · screenplay.fountain · *.tagged.* (shot-tagged copies, derived)
  bible/    characters/<id>/refs/*  locations/<id>/refs/*  style/
  board/    panels/<shot>-<stage>.{svg,png} · beatboards/*.{html,svg}
  motion/   <shot>/*.mp4 · scenes/<shot>/index.html
  audio/    vo/*.wav · words.json · music/ · sfx/
  cut/      timeline.json · exports/*.mp4
  views/    published local views (default board, freehand views)
```

## Stages

*Owner: WP-02 (the gating rule). Each stage's own entry is filled by the WP that owns its action — see the table.*

Nine stages, `STAGES` in the schema. `stages.<id>.state` is one of `locked · not-started · in-progress · waiting-spend · in-review · approved`.

Gating rule: a stage is `locked` until every earlier stage is `approved`. An action refuses to run on a locked stage and says which earlier stage is waiting. `current_stage` is the earliest stage that is not `approved`.

**One exception, part by part (WP-32).** On a film whose shots carry a `part`, the motion stage (clips and lip-sync) may work on **one part** before the whole film's key frames are approved: `motion/cli.ts` and `lipsync/cli.ts` `plan | status | step --part P7`. A part is open when all of these hold, worked out from the approvals already recorded (`motion/stage.ts#partOpenness`):

- the stages before the bible (intake, breakdown, **sketch**) are `approved` project-wide. A part needs the sketch stage approved exactly as whole-project opening does; there is no path that skips sketch;
- every live (not removed) shot in the part has an `approved` key frame with its file;
- every bible entry those shots name (`refs[]`, `lighting`) is `approved`, and so is every live bible image it owns. A shot whose `refs[]` names no style is made against the film's look, every style entry (`keyframes/plan.ts#entriesOf`), so then every live style entry and its images must be approved too.

Nothing stores that a part is open, and nothing is approved for the person: only their decisions open it. A part that is not open is refused with what is missing, as counts plus the first ids ("P7 is not open for motion: 3 key frames not approved (S07-030, S07-040, …), 1 bible entry not approved (LOC-x)"). A scoped run plans, cuts, prices and makes only that part's live shots; paid jobs still go through the rules guard and the spend gate. Without `--part`, nothing changes.

**`stages.motion.state` while a part is piloted.** The global state machine is unchanged: the stage stays **`locked`** until the whole film's key frames are approved. Working a part never unlocks it, and folding never approves a `locked` stage, even when every unit at it (the part's) is approved (`decisions/fold.ts#rollStage`). When the film's key frames are approved and the stage unlocks, folding rolls it straight away: units already made and approved count, and a shot that asks for a clip or lip-sync not planned yet keeps it open, so a part done early never approves the stage for the rest. **Where the part's progress shows:** on its units (status, the board), in `motion/cli.ts status --part P7` and `lipsync/cli.ts status --part P7` (their first line says the part is open and the stage locked), and in `motion/cli.ts parts`, one line per part, which the `status` action runs while motion is locked.

**Known dead end (a follow-up).** A motion stage with nothing to count (every shot a still, or every motion unit idle) is set `in-review` by its roll-up, but folding approves a stage only through approved units, and the decision format has no stage-level approval. Such a stage stays `in-review`. Nothing downstream waits on it (sound opens at key frames, export does not wait); a person's stage-level approval is a follow-up.

| # | Stage | Action | Entry filled by |
|---|---|---|---|
| 0 | intake | `intake` | WP-04 |
| 1 | breakdown | `breakdown` | WP-04 |
| 2 | sketch | `board` | WP-21 |
| 3 | bible | `bible` | WP-05 |
| 4 | keyframes | `keyframes` | WP-22 |
| 5 | motion | `motion` | WP-10 · WP-11 |
| 6 | sound | `sound` | WP-12 |
| 7 | assemble | `assemble` | WP-13 (stub) |
| 8 | export | `export` | WP-23 (Resolve handoff) |

### 0 intake
*Action: `actions/intake.md`; code `../breakdown/intake.ts`. Free.*

- Produces `script/source.md` (the story as given) and, unless the person chose "break it down directly", `script/screenplay.fountain`. Both are recorded as assets (`script-source`, `script-screenplay`; stage `intake`, kind `other`) at `pending-review`, and `script.source` / `script.screenplay` point at them.
- Stage state: `in-progress` while working, `in-review` once the files are recorded. Intake is `approved` when a person approves every intake asset (assets are units like any other, so decision folding handles them; folding then unlocks breakdown).
- For prose the person chooses **each time**: adapt to a screenplay first (`adapt`), or break the prose down directly (`direct`). The choice is not stored; `script.screenplay` is absent on the direct route.
- Recording is idempotent: re-running `completeIntake()` with the same files adds no second asset.
- Never re-adapts: once `shots[]` is not empty, the action stops and does not replace the source (a rule of `actions/intake.md`, not enforced in code).

### 1 breakdown
*Action: `actions/breakdown.md`; film rules `../profiles/film/breakdown.md`; code `../breakdown/`. Free.*

- Opens when intake is `approved`.
- Produces `scenes[]` (`sc<N>`), `script.beats[]` (`sc<N>_b<K>`), `shots[]` (`sc<N>_sh<M>`, at most 10 s and 2 principals) and a bible checklist (`bible.characters|locations|styles[]`, ids `char_*` / `loc_*` / `style_*`). All are stage `breakdown`, status `pending-review`; the stage is `in-review`.
- Writes `[[sc<N>_sh<M>]]` notes into a **tagged copy** of the approved script, `script/screenplay.tagged.fountain` (`script/source.tagged.md` on the direct route), recorded as `script.tagged` (`breakdown/apply.ts#tagScriptCopy`, `withTaggedCopy`). **The approved file is never written** and the intake asset (`script-screenplay` / `script-source`) keeps pointing at the file the person approved: an approved unit's content never changes silently, and tags are annotations, so the copy is a derived working file, not a review unit (no asset, no approval). The copy is reused while it is the approved text plus tags (`stripTags`), and rebuilt from the approved text if that changed. Lint reads the copy. On host A, store the copy with `storeAsset()` under the same name, set `script.tagged` to its uri and add nothing to `assets[]`; never re-point the approved asset's `file`.
- Ids are allocated by code, never by the agent; numbers are never reused; a shot inserted later takes a letter (`sc3_sh2A`).
- Idempotent: if `scenes[]` or `shots[]` is not empty, nothing is created and only missing tags are added. Lint errors (over 10 s, over 2 principals, no duration, no action, no scene) stop the write; a shot under 5 s or a non-canonical id is only a warning.
- Hand-off: the checklist entries are units of stage `breakdown`, so the breakdown is `approved` only when every shot **and** every checklist entry is approved. The bible stage then starts from the approved entries; the sketch board reads `shots[]`.

### 2 sketch
*Action: `actions/board.md`; code `../board/`. Free.*

- Opens when breakdown is `approved`. Produces one framing-diagram panel per shot (plain SVG drawn from the shot's `blocking`, `shot_type`, `camera`, `camera_move`, `duration_s`; thirds grid, labelled boxes, move arrow; no figures or faces) and 9-panel beat boards (`board/beatboards/beatboard-<scene>[-<n>].html`, and the same board as `.svg`; host A stores the SVG, because the claude.ai asset store refuses HTML).
- **The review unit is the shot at stage `sketch`**, not a panel asset. Each drawn shot becomes `stage: sketch`, `status: pending-review`, with `by_stage.sketch.output` pointing at the stored file (`board/panels/<shot>-sketch.svg`, via `storeAsset`, kind `panel`; the SVG is not a PNG). The panel is **not** added to `assets[]`: a second unit per panel would need its own approval, and the stage could never reach `approved` from the shot decisions the boards write. The stage is `in-review`; it is `approved` when a person approves every shot. Decisions fold unchanged.
- Deterministic and free: the same shot gives the same bytes; no provider, no spend gate, no network. All text from the script is escaped.
- Blocking is never invented. A shot with none still gets a panel (grid, camera note, "NO BLOCKING") and lint warns. Blocking enters the project only through `applyBlocking` (a proposal the agent writes from what the script says; rect `x`/`y` = top-left, ellipse `x`/`y` = centre, all 0-1 of the frame). It is refused for a panel under review or approved: a person sends it back first.
- Idempotent: a second run draws and stores nothing. A shot sent back (`needs-rework`) is redrawn only if its panel would differ (new blocking or camera); it then returns to `pending-review` with a "Revised: ..." comment. If nothing changed it stays sent back and the run says so.
- Beat boards group by scene (a scene with more than nine shots spills to a second board), are derived and regenerated each run, and show no review status.

### 3 bible
*Action: `actions/bible.md`; film templates `../profiles/film/templates/{character,location,style}.md`; code `../bible/`. Paid, or free through the manual provider.*

- **Opens** when every earlier stage is approved (the gating rule: intake, breakdown **and** sketch) and every checklist entry is approved. `plan` refuses otherwise and names the stage that is waiting.
- **Tracked on assets, not on the entries.** The checklist entries (`char_*`, `loc_*`, `style_*`) stay `approved` at stage `breakdown`; nothing here moves one backwards or re-opens it. The stage's units are **assets**, one planned per image, at stage `bible`, status `pending`, owner = the entry, no file yet: `<entry>_portrait` and `<entry>_turnaround` (Principal; a Supporting character gets a portrait only; Background gets none), `<entry>_plate` (each location), `<entry>_lookbook` (each style). The provider fills them **in place** (manual `ingest()` or the gate's `collect()`): the asset becomes `pending-review` with its file, and `stages.bible` is `approved` once a person has approved every one (decision folding, as for any stage).
- **Order**, enforced in code (`buildBibleJob`): lookbook first; then portraits and plates, each with the **approved** lookbook attached; then turnarounds, each with the **approved** portrait (first) and the lookbook. A unit whose references are not approved is refused, not generated. At most 14 references per unit (the image providers' limit); per-role sublimits are not enforced yet.
- **Every image goes through `gate.run()`.** One job per wave, id `job_bible_w<wave>_<hash of units + provider + model>_r<n>`, so a different provider or model is a new job with its own approval. Paid: the gate writes the `pending_spend` entry, the person approves the amount (`approve-spend`), then it runs and `collect()` records the files. Manual: free; the prompt package goes out and files come back through `ingest()`. `stages.bible` is `waiting-spend` while an approval is awaited, `in-progress` while images are being made, `in-review` once everything made is waiting for a person.
- **A frame that cannot be built is skipped, not fatal.** If the next ready frame cannot be built (for example more than 14 references), `step` reports its unit id and why and moves on to the next ready frame; a `--scene` batch builds the frames it can and reports the rest. If none can be built it says why for each. A frame a person names with `--units` that cannot be built is an error.
- **Status moves** (the only ones this stage makes): `pending → draft` when a job is cleared to run. A unit a person sent back (`needs-rework`) becomes `draft` with its old file cleared (the old file stays stored and the "Revised: …" comment names it), the person's words are added to the prompt, and the new take fills the same asset; a regeneration is a new job id (`…_r<n+1>`) with its own approval. `pending-review` is set by the gate or the manual provider on output. If the gate does not accept the run (refused, awaiting approval, failed), the units are put back exactly as they were, old file included. **Nothing here writes `approved`.**
- **One code-side repair.** A bible image that is `approved` or `pending-review` must have a file. If one has none (an `undo` restored its status after a revision had cleared the file), `finalizeBible()` sets it back to `pending` with the comment "Revised: restored without an image; needs generating", and `stages.bible` leaves `approved`. This is the only time code lowers an `approved` unit, and it is allowed only because the unit has no image: nothing a person approved still exists. Readiness never reports `approved` without a file, so dependents are not blocked behind a ghost approval.
- **Superseded references are flagged, never rewritten.** Each generated image carries `from:<ref id>@<fingerprint>` tags naming the reference files it was made from. `bible status` (and the action) flag an image whose portrait or lookbook has since been sent back, un-approved or replaced: "generated against a superseded …, consider sending it back". Code never changes the dependent; only a person sends it back.
- **Known gap (fold-level, WP-07a area, not fixed here):** an `undo` that spans a regeneration restores the old approval onto the new take.
- **Produces** `bible.characters|locations|styles[].refs[]`: after folding, `syncRefs()` sets each entry's `refs` to its **approved** images (lookbook, portrait, turnaround, plate order), keeps any ref that is not a bible image, and drops one a person un-approves. Later stages reuse `refs`, and still check the asset is `approved`.
- Idempotent: `plan` adds only missing assets; asking for a job twice before its files are back gives the same job id and one pending entry.

### 4 keyframes
*Action: `actions/keyframes.md`; code `../keyframes/`. Paid, or free through the manual provider.*

- **Opens** when every earlier stage is approved (the gating rule: intake, breakdown, sketch **and** bible) and every shot is approved. `plan` refuses otherwise and names the stage that is waiting.
- **The review unit is one planned asset per shot**, not the shot: `<shot>_keyframe`, kind `keyframe`, stage `keyframes`, owner = the shot, status `pending`, no file yet. Why: providers and the manual `ingest()` record a finished image as an asset unit moving to `pending-review`; making the shot the unit too would be two approvals for one frame, and would pull the shot off stage `sketch`, where its approval lives. With the asset as the unit the shot is never touched, the provider fills the asset **in place**, and folding approves `stages.keyframes` when a person has approved every key frame. Contrast §2 (the sketch panel is a free by-product, so the shot is its unit) and §3 (assets, as here).
- **References.** Each key frame is made from the **approved** bible images of the entries the shot names in `refs[]`: every character's turnaround (the portrait if the character has none), the location's plate, and the lookbook (a shot naming no style gets every style's lookbook). **A lookbook is attached only when a location plate is** (`keyframes/plan.ts#neededRefs`): without a plate the model copies the lookbook's room, objects and people, so the look goes in as text only, and the frame neither sends nor waits for a lookbook. Where one is attached, its note says "for light, palette and grain only; do not copy its room, objects or people" (bible jobs use the same note). **The `Look` text is the shot's own styles** (`shotStyles`), with "Use for:" and "Negative prompt:" notes left out, and a style the shot's `prompt` already words is named, not repeated. **The negative** sent is the shot's `negative` merged with the film's (`bible/plan.ts#projectNegative`: every style entry's `Negative prompt:` note), repeats dropped; bible jobs send the film's. Bible prompts' "Overall look of the film" is the house style alone when the project has one (`house-style`), else every style entry (`filmLook`). **A source frame**: `shot.source_frame` names another shot whose approved key frame is attached (role `frame`) and stamped like a bible reference; until it is `approved` with a file the key frame is `blocked` on `<id>_keyframe`; a loop or an unknown shot stays blocked (integrity reports an unknown id or the shot itself). They are read from the entries' `refs[]` (what `syncRefs()` set), and each asset is still checked to be `approved` with a file; one that is not (or is not yet in `refs[]`) makes the key frame `blocked`, listing it, and `step` refuses it. At most 14 references per frame (the providers' limit); per-role sublimits (for example 4 character references on a Gemini Flash model) are **not** enforced. Pictures the person supplied for the shot (`reference` assets owned by it) are added.
- **A layout** (`shot.layout = { uri, sha256, mime?, from?, set_at?, mode? }`): a plain 3D-blockout render from the shot's camera, made by a script in the project and recorded with `keyframes/cli.ts layout` (`keyframes/layout.ts`), which stores the file through the host (`storeAsset`, kind `other`; not added to `assets[]`) and writes its sha256. How the key frame uses it is its **mode** (`layout.mode`, set with `layout --mode`; a step's `--layout-mode` overrides it for one job; `layoutModeOf`): `attach`, the default and what a layout always did, sends it **first** as ref `<shot>_layout` with role `layout`, beside the usual references, in one generation (the prompt says to keep its camera, composition and every position and size and take only the look from the rest; the plate's note says "for the look of the place only"); `off` builds the job as if there were no layout; `two-step` makes the key frame **in steps** (`layoutStepPlan`): step 1 restyles the layout, sent alone as ref `<shot>_layout` with role `layout`, from words only; then one identity step per character in frame with an approved turnaround (portrait if none), each an edit of the step before (ref `<key frame>_step<n>`, role `previous-step`, first) with that character's image. So in mode two-step `neededRefs` is the characters' images only: it does not wait for, or attach, the plate or lookbook (readiness uses the shot's own mode; the audit uses the take's, stamped `layout-mode:two-step`). The job label ends with the mode and the number of generations (`layoutGenerations`), so the spend and allowance lines show them. A paid provider gets one job per step (`<take job>_s<n>`, the last step is the take's job; `keyframeJobId` also hashes the layout's key, so a new layout starts afresh), each with its own `pending_spend` entry, quoted together and run in order once all are approved (`keyframes/run.ts`). After a step before the last is collected, `parkLayoutSteps` (run by `finalizeKeyframes`) moves its file off the key frame into **`layout_steps`** (`{ step: restyle|identity, for?, uri, hash?, job, layout, at? }`), clears `file` and puts the key frame back to `draft`: it is not a take and nobody reviews it. `layoutStepsDone` counts the recorded steps of the current take, so a failed later step is retried alone. The manual provider gets one item with `steps` (`JobItem.steps`, printed in order by the package); `ingest --step-files` records the earlier files. A send-back (`needs-rework`) clears `layout_steps`, so the redo starts at step 1. The take is stamped `layout:<sha256 prefix>` (a later step keeps the earlier step's `from:` stamps and adds its own); `status` (`layoutState`) reports `pending`, `used`, `not-used` (made without the layout the shot now has) or `changed` (made from an earlier one, also listed in `superseded` as `<shot>_layout`). **Changing or removing a layout moves no status**, on the key frame or the shot, the same as a replaced bible image: reported, and only a person sends a frame back. A sheet re-import keeps it (it is not a sheet column). The rules guard's treatment is in §Rules guard. See `actions/keyframes.md` §Layout from a 3D blockout.
- **The sketch panel is not attached.** It is an SVG and neither image provider accepts SVG (`providers/gemini-image/image-common.ts` lists png, jpeg, webp, gif), and akuko adds no rasteriser. The composition travels as text instead: shot type, camera, move, action, the scene heading and the shot's `blocking` boxes as thirds and size ("Mara: left third, lower third, medium"). Blocking is never invented; with none the prompt says so.
- **Every image goes through `gate.run()`.** The default job is **one shot** (the next one ready), id `job_kf_<hash>_r<n>`, so each `approve-spend` binds to the amount shown for that one frame (`approve <amount> <CUR>`). The hash covers the **units, the provider and the model**: asking again with another model (even a cheaper one) is a new job and needs a fresh approval, and the gate refuses another provider under an approved id. `--scene <id>` or `--units a,b` makes one job for several frames and one approval for the total. Paid: the gate writes the `pending_spend` entry, a person approves, then it runs and `collect()` records the file. Manual: free; the prompt package goes out and the file comes back through `ingest()`. `stages.keyframes` is `waiting-spend` while an approval is awaited, `in-progress` while frames are being made, `in-review` once everything made waits for a person.
- **Status moves** (the only ones this stage makes): `pending → draft` when a job is cleared to run; a frame a person sent back (`needs-rework`) becomes `draft` with its old file cleared (it stays stored; the "Revised: …" comment names it), the person's words go into the prompt, the new take fills the same asset, and a regeneration is a new job id (`…_r<n+1>`) with its own approval. `pending-review` is set by the gate or the manual provider on output. If the gate does not accept the run, the units are put back exactly as they were. **Nothing here writes `approved`.**
- **One code-side repair** (as in §3). A key frame that is `approved` or `pending-review` must have a file. If one has none (an `undo` restored its status after a revision cleared the file), `finalizeKeyframes()` sets it back to `pending` with "Revised: restored without an image; needs generating", and the stage leaves `approved`. Allowed only because no image exists; readiness never reports `approved` without a file.
- **Superseded references are flagged, never rewritten.** Each take carries `from:<bible asset id>@<fingerprint>` tags (the bible stage's format) for the images it was made from, and `layout:<sha256 prefix>` for its layout. `status` flags a key frame whose turnaround, plate or lookbook has since been sent back, un-approved or replaced, or whose layout has changed. Code never changes the key frame; only a person sends it back. The at-scale continuity audit is built: see `actions/keyframes.md` §Audit and `../audit/` (below).
- **Produces** a key-frame asset (`<shot>_keyframe`, `file`, `by_stage.keyframes.output`) owned by each shot. Motion (stage 5) reads the approved asset.
- Idempotent: `plan` adds only missing assets; asking for a job twice before its file is back gives the same job id and one pending entry.
- **Continuity audit (WP-14, advisory).** `audit/` (`auditProject(project) → AuditReport`, pure) checks every made key frame structurally (references used, references still current, characters in the prompt, at most 2 principals, one model per scene, the right lookbook, made from the shot's current layout) and takes the agent's own visual notes (`audit record`). It writes `board/audit.json` and `board/audit.md`, and the agent's `Audit: ... (audit <run>)` comments on the frames; re-running swaps only those. **It moves no status**: only a person sends a frame back, into the normal `needs-rework` flow. Motion may call the summary.

### 5 motion
*Action: `actions/motion.md`; code `../motion/`. Paid, or free through the manual provider. WP-10 (clips). HTML scenes are WP-11's: the HyperFrames engine (`../engines/hyperframes/`) and `../blocks/` are built, but this action does not use them yet.*

- **Opens** when every earlier stage, through `keyframes`, is approved. `plan` refuses otherwise and names the stage that is waiting. One part may open early with `--part` (§Stages, WP-32).
- **The review unit is one planned asset per shot**: `<shot>_clip`, kind `clip`, stage `motion`, owner = the shot, status `pending`, no file yet (the same shape as §4). The shot and its key frame are never touched; the provider fills the asset in place; folding approves `stages.motion` when a person has approved every clip.
- **Start frame and prompt.** The start frame is the shot's approved key frame (`JobRef role: 'start-frame'`); a clip whose key frame is not approved with a file is `blocked`. The length is the shot's `duration_s` (a shot with none is refused), made the shortest length the model makes that is at least as long (`cover`, the default: a short clip cannot be stretched in the editor), or the closest one with `--fit nearest`; the spend line shows the seconds billed beyond the shot and a note says so. The prompt is the shot's written action, camera and move; nothing is invented.
- **Every clip goes through `gate.run()`.** Default job is one shot, id `job_mo_<hash>_r<n>`; the hash covers units, provider, model, each clip's seconds and the sound choice, so any of them changing is a new job with a fresh approval. The job label carries the per-second arithmetic the spend line shows. `--scene` / `--units` give one approval for several clips.
- **Unsent reservations (host A, R-11).** A ledger entry with `reserved: true` (status `submitted`) holds money for a job the reserve phase checked but did not send (`lib/spend.md` §Host A). It counts against the cap like any reservation, but it is not a run: job ids and readiness ignore it, so the send phase builds the same job. The send phase removes the flag (and saves that) before the call; `--phase release` cancels an unsent one at no cost. Integrity refuses the flag on any other status.
- **Retry cap per shot** (in `motion/`, not the spend gate): paid attempts = ledger entries for the clip, from a paid provider, that cost money by the ledger's rules (`done`: actual else estimate; `failed`/`cancelled`: actual else 0), so a call that never reached the provider is not an attempt (manual takes excluded). A batch that partly fails is recorded for the clips that were made; the others settle at 0, stay draft and are remade by a new job with its own approval. Default 3; at the cap `step` refuses with the count and the money spent on that shot. `--max-attempts N` raises it, and an agent passes it only when the person asked in their own words.
- **Sound is off by default.** Where a model can make sound it is a separate model id in config (`...#audio`) with its own price; `--audio` selects it.
- **Stage state**: one roll-up for clips and lip-sync, `motion/stage.ts#refreshMotionStage` (WP-32), used by both steps and their command lines. It counts the active clips (video shots), the lip-syncs still asked for and the line cuts they need, and the units a live shot asks for that are not planned yet; **never** idle units (a clip of a shot that is no longer video, a lip-sync or line cut of a shot that no longer wants one) or removed rows. `waiting-spend` while an approval is awaited for something still to make, `in-progress` while something is still to make, `in-review` when nothing is (everything made waits for a person, or there is nothing to make at all: a film of stills). It never touches `locked` and never writes `approved`: folding approves the stage over the same units. Folding needs at least one unit to approve, so a motion stage with nothing to make stays `in-review`; nothing downstream waits on it (sound opens at key frames, export does not wait). Status moves, send-back handling and the fileless repair are as in §4. **Nothing here writes `approved`.**
- **Manual ingest of a clip** (`motion/run.ts#ingestClip`, `motion/clip-ingest.ts`). The file is stored as it is, sound and all. Then: (1) its length is read from the mp4/mov header (`handoff/probe.ts`) and compared with the shot's `duration_s`; a clip shorter than the shot, or more than 0.5 s longer, gets one agent comment on the clip ("Clip runs 3 s; the shot is 3.5 s: the last frame needs holding for 0.5 s at assembly"; "… the export uses its first 6 s and cuts the last 2 s"), replaced when a new take comes back, and the same line in the output. Never a refusal. (2) A clip with a sound track has its sound copied, when ffmpeg is on the PATH, to `sound-incoming/clip-audio/<shot>_clip-audio.wav` (`-2`, `-3`… for later takes; nothing is written over). It is a by-product file: no asset, no status change. No ffmpeg: one line. `--no-keep-audio` skips it. A sent-back clip is replaced in place, any other clip with a file is refused (§Status transitions).
- **Produces** a clip asset (`<shot>_clip`, `file`, `by_stage.motion.output`) owned by each shot.

### 6 sound
*Action: `actions/sound.md`; code `../sound/`; provider `../providers/tts/elevenlabs/`. Paid, or free through the manual provider.*

- **Opens** when every stage **up to and including keyframes** is approved (and every shot is approved). **Motion need not be approved.** This differs from the strict order in §Stages (sound after motion): shot lengths are fixed by key frames, and a voice-over needs only a length to fit, not a clip. `assertOpen` checks exactly this; `plan` moves `stages.sound` from `locked` to `not-started` itself (folding never unlocks it while motion is open). If motion later changes a shot's length, `sync` re-checks every take against its shot. Recorded as drift from the §Stages gating rule (WP-12).
- **The review unit is one planned asset per shot that has narration text**: `<shot>_vo`, kind `vo`, stage `sound`, owner = the shot, status `pending`. Same reasoning as §4: the shot stays approved at `sketch`, the provider or manual `ingest()` fills the asset in place, and folding approves `stages.sound` when every sound unit (voice-over, music, sfx) is approved.
- **Narration text is never invented.** It is `shot.narration` when set. A shot with only a `script_line` is *proposed*, not planned: `plan --script-lines <ids|all>` is the person's explicit confirmation and is recorded as the tag `text:script_line` on that unit plus the agent comment "Narration from script line, confirmed by you in chat". A shot with no text has no unit. `narration` always wins over a script line.
- **Every voice-over goes through `gate.run()`.** Default job is **one shot**, id `job_snd_<hash>_r<n>`; the hash covers the units, the provider, the model, the voice and the exact text, so changing any is a new job with a fresh approval (`…_r<n+1>` for a re-record after a send-back). `JobItem.prompt` is the text exactly, so the per-character price multiplies the real characters (`ElevenLabs`: `<n> characters × <price> USD/character`). The voice travels as a ref `{role: 'voice', id}`; there is no default voice, the person chooses. Paid: hosts B and C only.
- **Word timings are real or absent.** The provider returns per-character times; `sound/words.ts` groups them into words (ms). A take recorded without them carries the tag `no-words`; nothing is estimated. Each take has a words file next to its audio (shot-relative ms, format `akuko-vo-words`); the audio asset points at it with the tag `words:<uri>`. Words files are stored files, not assets (they are not units).
- **`audio.narration`** (`NarrationBlock`) is rebuilt by `sync` from the **approved** takes only: each placed at its shot's start (sum of the `duration_s` of every earlier shot, shot order), words moved to composition-absolute ms, laid on one silent WAV (`audio/vo/narration.wav`), `duration_ms` = film length, `voice_id` when all takes share one, `generated_at` = the build time. It is cleared when no take is approved. It is refused for a shot with no duration. A take whose audio (compared in sample frames) or last word runs past its shot is **skipped** with a named warning (take, shot, lengths) and the rest is still built; it is also reported as soon as it comes back, as the agent comment "Audio runs 8.4 s; the shot is 6 s" on the `<shot>_vo` asset and in the command output. akuko changes neither the shot nor the text. If any approved take is not a 16-bit PCM WAV of one format, no block is written (assemble joins audio then) but captions still are.
- **Captions** (`audio/vo/captions.vtt`, `.srt`) are a pure function of the words (`sound/captions.ts`): max 42 characters and 5 s per cue, a break at a pause of 1 s or more and after a sentence end; cue times equal word times.
- **Music and SFX** are person-supplied (`add-music` / `add-sfx`): `music` / `sfx` assets at `pending-review` in this stage, tags `supplied`, `licence:<their words>` (required), `source:<…>`, `placement:film|scene:<id>|shot:<id>` (a shot placement also sets `owner`). akuko generates none and cannot verify the licence. Once a person approves one, the export places it (§8) and `assemble rough` lays it (§7) where its placement says; there is no room-tone marker on these assets.
- **Status moves** (the only ones this stage makes): `pending → draft` when a job is cleared to run; a take a person sent back (`needs-rework`) becomes `draft` with its old file and words stamp cleared (the "Revised: …" comment names the old file), the new take fills the same asset under a new job id and approval. `pending-review` is set by the gate or the manual provider on output. If the gate does not accept the run, units are put back exactly as they were. One repair as in §3/§4: a sound unit `approved` or `pending-review` with no file goes back to `pending`. **Nothing here writes `approved`.**
- **Text drift is flagged, never rewritten.** A take is stamped `text-hash:<h>` and `voice:<id>`; `status` says "the shot's text changed since this take" when they differ. Only a person sends a take back.
- Known edges: a second audio file for a unit that already has one is refused unless the unit was sent back (§Status transitions; use `words` to add timings later); on host A, where `storeAsset` may register every stored file as an asset, the words, narration and caption files would show up as units (follow-up).

### 7 assemble
*Action: `actions/assemble.md`. `assemble preview` (B-11), `assemble rough`, the rough cut as a review unit (`assemble roughcut` / `send-back`) and picture lock (`assemble lock`) are built (`../assemble/`). Free.*

- **`assemble preview` is a by-product, not a review unit.** It holds each live shot's approved key frame for the shot's `duration_s`, in film order, black where none is approved, with a gentle move only where the shot asks for one (`assemble/preview.ts#previewMove`), and writes one silent MP4 when ffmpeg is available (`<project>/cut/preview/animatic-preview.mp4`). It writes nothing to `akuko.json`: no unit, asset, decision or ledger entry, and no stage state (`stages.assemble` is left as it is). Free: no provider, no spend gate.
- **`assemble rough` is a by-product too, not a review unit**, with the same guarantees: it writes nothing to `akuko.json` (no unit, asset, decision, ledger entry or stage state) and spends nothing. It writes one MP4 (`<project>/cut/rough/rough-cut.mp4`) when ffmpeg is available. Picture per live shot, in film order, each exactly its `duration_s`: the approved `<shot>_clip` (a longer clip cut at the shot's end, a shorter one holding its last frame), else the approved key frame with the preview's move, else black with the reason. Sound: approved `<shot>_vo` takes at their shot's start + 0.1 s (-16 LUFS), else the `audio.narration` track; then the project's **approved** `music` / `sfx` assets with their file on disk, where their `placement:` tag says (§6): `shot:<id>` from the shot's start trimmed to it, `scene:<id>` across the scene's shots in the cut, `film` from the start to the end; music at -24 LUFS ducked under the voice, effects at -24 LUFS. Any other status is never laid and is listed "not laid: <id> (<status>)", as is an approved one with a missing file, no placement, or a shot or scene not in the cut. Flags override for that render only: `--music` replaces all the project's music, `--sfx <file>@<shot>` adds effects, `--no-project-beds` lays none of the project's; room tone comes only from `--room-tone` (no asset field marks room tone). With `audio.master` set the cut follows the master clock and is placed by the export's own plan (`handoff/plan.ts#buildPlan`, via `assemble/rough.ts#planRoughCut`): every shot and card on the same frame as the FCPXML (`assemble/parity.test.ts`), overlaps cut, approved cards and lip-syncs cut in where the export places them, black gaps, the master laid whole and untouched, takes and the project's music and effects covered by it; flag beds still go on top. Planning is pure (`assemble/rough.ts#planRough`).
- **The rough cut as a review unit: one asset, `roughcut`** (kind `timeline`, stage `assemble`, name "Rough cut"), made only by `assemble roughcut` on hosts B and C. Its file is `cut/rough/roughcut-<cut>.mp4`, where `<cut>` (16 hex) digests everything that decides the cut (`assemble/rough.ts#cutSummary`: each shot and card with its frames, file, file hash and move, each sound); its tags are `roughcut`, `cut:<cut>`, and `waiting:<unit>` for each unit a send-back waits on. A manifest `cut/rough/roughcut-<cut>.json` beside it lists the summary. Statuses: code writes only `pending-review` (a new or revised render; the stage shows `in-review` once it is open, and a `locked` stage stays locked, as for a part worked ahead); **only a person's decision writes `approved` or `needs-rework`**. A render never replaces a rough cut at `pending-review` or `approved` that shows a different cut: it is refused with what changed. A sent-back (`needs-rework`) rough cut is rendered again once every `waiting:` unit is approved again, back at `pending-review` with an agent comment "Revised: … What changed: …; re-rendered N part(s) …"; the earlier render's file is kept. Parts are cached in `cut/rough/parts/` by content, so only the changed span is re-rendered.
- **Send-back of one shot from the rough cut** (`assemble send-back`): two `request-changes` decisions in the person's words (`chat@1`): one on the picture unit the cut shows for the shot (clip, lip-sync clip, key frame or card), which goes back to its own stage at `needs-rework`, and one on `roughcut`, text "<shot>: <their words>". Nothing else is written but the `waiting:<unit>` tag.
- **Picture lock** is a person's `note` decision on `roughcut` (`chat@1`), text `lock picture · cut <cut>[ · via <how>]`, recorded only from their exact words "lock picture" (`assemble/rough.ts#lockDecision`; refused for anything else, an agent author, someone not in `people[]` when it lists any, a rough cut that is not `approved` or not the current cut, or a lock already in force). There is no lock field: picture is locked while the latest such note (by a person, in `people[]` when it lists any, and not voided by an agent comment "Picture lock cleared (lock <its decision id>)") names the cut on file and the rough cut is `approved` (`roughCutStatus`). The cut's digest includes each picture and sound file's stamp on disk (`fileStamp`: size and a hash of its start, middle and end), so a file replaced or edited outside akuko changes the cut. When the cut changes (an approved shot sent back, replaced or moved; a card or sound changed), the lock stops being in force at once and the next `roughcut` / `lock` run writes the agent comment "Picture lock cleared (lock <decision id>): … Changed: …", one per lock not in force, in one pass; never while a file the cut is made of is missing or unreadable (the lock is then left as it is, and nothing is rendered or locked). A render records nothing if the `roughcut` unit changed while it rendered. It changes no status and no stage state; the export does not read it.

### 8 export
*Action: `actions/export.md`; code `../handoff/` (WP-23). Free.*

- **A by-product, not a review unit.** The export moves no stage or unit status and writes nothing to `akuko.json`. It does not wait for `assemble` or `sound` to be approved: it exports what is `approved` now and lists the rest. `stages.export` is left as it is; nothing sets it `approved` yet (that belongs to the parked FFmpeg master, plan Round 7).
- Writes `<project>/export/resolve/` (media in shot order, `timeline.fcpxml`, optional EDLs, README, LEFT-OUT, checksums, `export-manifest.json`). A re-run replaces only the files the manifest lists.
- The frame rate is not in the project; it is chosen at export (`--fps`, default 24).

## Status transitions

*Owner: WP-02 (the rules below). WP-07a adds the decision-driven rows in §Decision folding; WP-03 adds the spend-gate rows for `waiting-spend` in `lib/spend.md`.*

Unit status (`UnitStatus`): `pending · draft · pending-review · needs-rework · approved`.

| From | To | Who | When |
|---|---|---|---|
| `pending` | `draft` | action | starts producing the unit |
| `draft` | `pending-review` | action | the unit's output exists (stored via `storeAsset`) |
| `needs-rework` | `draft` → `pending-review` | action | revising after a request for changes; add a "Revised: …" comment |
| `pending-review` | `approved` | **person only** | an `approve` decision, folded |
| `pending-review` | `needs-rework` | **person only** | a `request-changes` decision, folded |
| any | previous value | **person only** | an `undo` decision, folded |

Hard rules:

- **No action writes `approved`.** Only folding a person's `approve` decision does.
- An action never moves a unit backwards except to revise one a person sent back.
- **Manual ingest into a planned asset that already has a file** (`providers/manual/index.ts`, every stage): if a person sent it back (`needs-rework`), the new file fills the same asset under a new file name, the old file stays stored and a "Revised: …" comment says where; otherwise it is refused, naming the unit (send it back first). Ingest never leaves a stray asset beside a sent-back unit.
- **Extra take** (`ingest --new-take`, only on the person's word; bible, key frames and motion take the flag, sound and lip-sync do not): the file becomes its own asset `<unit>-<stage>` (then `-2`, …), owner = the unit, tag `extra-take`, `pending-review`, under a file name no other asset uses, with an agent comment saying what it is. **The unit is left exactly as it was**: file, status, `by_stage`, comments (also when the gate's `collect()` records the job's files later). A person reviews the take like any asset, but it is outside its stage's roll-up (`decisions/fold.ts#outOfRollup`, like idle and removed units; the stages' own roll-ups count only planned units): waiting, sent back or approved, it never holds the stage open, reopens it or approves it. Approving it does not replace the unit, and later stages read only the unit. To use the take's file, the person sends the unit back and that file is ingested again (it replaces the unit in place). A unit with no file yet is filled in place, as without the flag, with a warning.
- A stage becomes `approved` only when every unit in it is `approved`; it becomes `in-review` when its units wait for a person.

## Decision folding

*Owner: **WP-07a**. Code: `../decisions/fold.ts` (`foldDecisions`). Stores: `../decisions/{artifact-db,jsonl,ikenga}.ts`. View side: `../views/contract.md`.*

Every action starts by folding: `readDecisions(since?)` through the host adapter, then `foldDecisions(project, decisions, {conformed})`, then `writeState()` if `report.changed`. Then tell the person what the report says, including every `rejected` entry and every invalid record. Without code (host A), or from the shell, use `../decisions/cli.ts` (`fold` on B/C, `fold-file` on A; `actions/review.md`).

**What folds into what**

| Decision | Effect (when accepted) |
|---|---|
| `approve` | unit → `approved` (+ the person's comment if it has text) |
| `request-changes` | unit → `needs-rework` + the person's comment |
| `note` | the person's comment; status unchanged |
| `approve-spend` | `pending_spend[].status = 'approved'`, `.decision = <id>`; only if `canApprove(project, job, decision)` passes (budget, cap, **amount shown ≥ the job's bound**: `../views/contract.md` §7) |
| `decline-spend` | `pending_spend[].status = 'declined'`, `.decision = <id>` |
| `undo` | reverses exactly the decision named in `undoes` |
| `dismiss-flag` | the quality flag named in `flag` → `dismissed` (§Quality flags); a `request-changes` carrying `flag` also marks it `accepted` |

- **Comments.** A person's comment is `{ts: at, stage, author: by, text, decision: id}`.
  - Every status change folding makes also leaves a trail comment, `{author: 'agent', text: 'Status: <was> → <now>', decision: id}`. The trail is how `undo` knows the status the unit had just before that decision, even if an action revised it in between. Don't edit or delete trail comments.
  - Actions add their own "Revised: …" comments without a `decision` id, as before.
- **Stages.** When a stage's last unit is approved, the stage becomes `approved` (removed rows, idle motion units and extra takes are not counted: §Status transitions). The next stage unlocks (`locked → not-started`) and `current_stage` moves on. If an undo un-approves a unit, its stage goes back to `in-review`. Every later stage that had opened then goes back to `locked` (`fold.ts#relockLaterStages`), because a stage is open only while the stages before it are approved: an undone key frame locks motion, assemble and export again, and sound too (sound waits on key frames, not on motion, so a reopened **motion** stage leaves sound as it is). Only the stage state changes: the later stages' units, files, comments and spend entries are kept, and their actions refuse to run while locked. When the earlier stage is approved again the later stage unlocks and rolls from the units it already has (as for a part worked ahead), so no work is lost.
- **Time.** `updated_at` on a unit and the project follow the decisions' `at`, never the clock.

**Properties**

- **Idempotent by decision id.** Pass everything the store holds every time if you like. Ids already in `decisions[]` are skipped, and a re-fold changes nothing.
- **Order-independent.** Decisions apply in one total order: `at` as an instant, then `id`. `decisions[]` is kept in that order. A decision that arrives late is slotted into its place: an older decision never overrides a later one on the same unit or job. The arrival order and the batching do not change the result.
- **`undo`.**
  - Reverses the named decision: its status change (back to the trail's `<was>`, repairing the trail if it was not the latest) and its comment.
  - An undo of an undo re-applies the original.
  - An undo must be later than its target and on the same unit.
  - An undo whose target hasn't arrived is not stored. It is reported as `unknown-target` and tried again on the next read. **Don't advance a `since` cursor past a read that reported `unknown-target`.**
  - An undo of a decision on a stage the unit has left, or of an approval whose job has run, is refused.
- **Only a person approves (R-12).** `approve`, `approve-spend`, `undo` and `dismiss-flag` count only when both hold:
  - `by` is not an agent name (`fold.ts#AGENT_AUTHOR`);
  - `view` is on the conformed-views list (`../decisions/conformed.ts`), or is `chat@1` in the exact words akuko asked for: `approve <amount> <CURRENCY>` for a spend, `approve <unit id>` for one unit, `dismiss <flag id>` for a flag, or `approve <unit id>` for a flag on that unit (approve it as is), or, for a batch from chat, `approve all <N> <scope words> · batch <uuid>` on exactly N records sharing that text, one per unit (else `chat-batch-mismatch` for all of them; first word any case). A chat `undo` is always refused (`chat-undo`).
  - A confirmed batch from a view (`views/contract.md` §4) is one ordinary `approve` per unit, each with text ending ` · batch <uuid>`. Each is folded on its own; one on a unit that was `needs-rework`, on an asset with no file, or on a unit with an open `block` quality flag, is refused (`batch-ineligible`, with a notice) while the rest apply. Its one-click undo is one ordinary `undo` per approval.

  Notes, requests for changes and declines are accepted from any view. No action, and nothing folding writes for itself, ever sets `approved`.
  - **A chat reply is the person's decision, recorded by the agent, never the agent's.** `review/chat.ts decide` / `batch` (any waiting unit, or a confirmed list) and `review/flags.ts decide` (a reply to a quality flag) write the `chat@1` decisions, and only on the exact words above (`--said`, checked before anything is written; anything else is `not-exact` and nothing is stored). It never infers a reply from "yes", "ok", "fine" or a thumbs-up, and it never signs as an agent (`not-a-person`). That is not an action setting `approved`: the approval is the person's, folded like one from the board.
- **Rejected decisions stay visible.**
  - They stay in `decisions[]` (apart from unknown units and early undos, which integrity forbids storing).
  - They are listed in `report.rejected` with a reason. Tell the person.
  - Their unit gets a `Not applied: …` agent comment.
  - A rejected unit decision stays rejected. A refused `approve-spend` is visible as a waiting job whose latest decision is that approval. The person approves again. A refused approval is not revived when the cap is raised later (consent is to the amount shown, at the time); the over-cap and no-budget refusals say so.
- **Stale decisions.** A unit decision for a stage the unit has left (`stale-stage`), or on a unit with nothing produced yet (`not-reviewable`), is refused, with a notice.

**Cursors (`since`)** are per store. They only save reading; correctness never depends on them, and none is stored in `akuko.json`.

| Host | Store | Cursor |
|---|---|---|
| A | DB collection `decisions`, one row per decision | `db:<updatedAt>` of the newest row (rows at or after it are re-read) |
| B | `<project>/decisions.jsonl` | `jsonl:<byte offset>` after the last complete line (a half-written last line is left for next time) |
| C | `iyke iframe-state` → mirrored into `decisions.jsonl` | the mirror's `jsonl:<offset>`. Always mirror before reading: a pane reload clears the iframe state |

**Decision-driven status rows** (adds to §Status transitions)

| From | To | Who | When |
|---|---|---|---|
| `pending-review` / `needs-rework` / `approved` | `approved` | person | `approve` folded |
| `pending-review` / `needs-rework` / `approved` | `needs-rework` | person | `request-changes` folded |
| any | the trail's `<was>` | person | `undo` of that decision folded |
| `pending_spend` `awaiting-approval` / `declined` | `approved` | person | `approve-spend` folded and `canApprove` passed |
| `pending_spend` `awaiting-approval` / `approved` | `declined` | person | `decline-spend` folded (not after the job ran) |
| `pending_spend` `approved` / `declined` | `awaiting-approval` | person | `undo` of the spend decision folded (not after the job ran) |

## Quality flags

*Owner: AI quality flags (default-board@0.9). Code: `../review/flags.ts` (add / list / clear), `../decisions/fold.ts` step 2c (closing), `../schema/integrity.ts` (references). Board: `../views/contract.md` §4 "Quality flags".*

A **flag** is a problem an agent spotted in what a stage produced: a long neck, a photographic look where the house style is clay, a logo on a cap the bible says is plain, a character drawn too short, a name label dropped from a turnaround. It lives on the unit's current stage record, `by_stage[<stage>].flags[]`, so it reaches the person on the board instead of staying in chat.

| Field | Meaning |
|---|---|
| `id` | `flag_<hex>` (unique in the project) |
| `ts`, `stage` | when it was raised, and the stage whose output it is about (= the key it is filed under) |
| `kind` | `anatomy` · `style-drift` · `wardrobe-logo` · `likeness` · `text-in-image` · `continuity` · `other` |
| `severity` | `info` (worth a look) · `warn` (probably needs a change) · `block` (a confirmed batch leaves the unit out while it is open) |
| `text` | what is wrong, in plain words |
| `evidence` | the file looked at: `uri`, `sha256` (hashed from disk on B/C), `asset`, optional `view` (front, side…) and `region` (0–1 box) |
| `suggested_change` | words a send-back could use; the person edits them before anything is sent |
| `source` | who flagged it, e.g. `agent:claude-opus-5-5` |
| `status`, `decision` | `open`, or `accepted` / `dismissed` with the id of the person's decision that closed it |

**Raising one (the agent).** After ingesting a file, look at it against the bible: the character's description and wardrobe notes, proportions (height, build), the style entries and their negatives, `rules` (banned terms, never-from-photo). For each clear problem, one `node --experimental-strip-types review/flags.ts add --project <dir> --unit <id> --kind <kind> --text "<what is wrong>" [--severity …] [--suggest "<change>"] --source "agent:<model>"` (host A: `--project-file <saved akuko/project> --out <file>`, then ArtifactData `set` with `if_version`). Re-running a check is safe: the same finding about the same file is refused as `duplicate`. `clear` withdraws an open flag raised by mistake or made moot by a new take; a closed flag is never removed.

**What a flag never does.** It changes no status, comment, stage, budget or spend; it sends nothing back, approves nothing, and nothing on the board is pre-filled or ticked until the person clicks. Raising one is the agent's observation and needs no OK. Closing one is always the person's decision:

| Decision (person, on the board or in chat) | Effect on the flag |
|---|---|
| `request-changes` with `flag` ("Send back with this": the composer starts from `suggested_change`, the person edits and submits) | the unit is sent back as usual **and** the flag becomes `accepted` |
| `dismiss-flag` with `flag` ("Dismiss"; chat: exactly `dismiss <flag id>`) | the flag becomes `dismissed`; the unit is unchanged |
| `approve` + `dismiss-flag` from the one chat reply `approve <unit id>` ("Approve as is", `flags.ts decide --action approve`) | the unit is approved and the flag `dismissed` |
| `note` with `flag` ("Note") | the person's note; the flag stays `open` |
| `undo` of either closer | the flag is `open` again (and an undone send-back restores the status, as always) |

- **Folding derives the flag's status from the decisions** (`fold.ts` step 2c): the first effective closer in the total order closes it; with none, or all undone, it is open. So it is idempotent and order-independent like the rest of folding. A closer that was refused with a notice (stale stage, removed unit, not a person…) closes nothing.
- `dismiss-flag` is held to the same provenance as an approval (R-12): a person, from a conformed view, or `chat@1` in the exact words `dismiss <flag id>` (or `approve <unit id>` when the flag is on that unit). An agent never dismisses its own flag: it uses `clear` (withdraw) instead, which leaves no decision.
- **In chat** (`actions/review.md` §3b): `flags.ts next` gives the oldest open flag with the exact replies to offer (`approve <unit>` · `send back <flag>` · `dismiss <flag>`); `flags.ts decide --flag <id> --action approve|send-back|dismiss [--said "<reply>"] [--text "<words>"]` turns the person's reply into the decisions above (`view: "chat@1"`), folds them, and writes nothing if folding would refuse any. A send-back's text is the person's own words, else the flag's `suggested_change`.
- Rejected: `unknown-flag` (no such flag on that unit; nothing dismissed), `flag-closed` (a second closer after the first; reported, kept). A confirmed batch approve on a unit with an open `block` flag raised before it is `batch-ineligible`; a plain approve of that one unit is the person's call and stands (the flag stays open).
- A flag about an earlier take (the unit's file changed since) is shown as such (`list` prints `earlier_take`); look again, then `clear` it or leave it for the person.

## Real projects: sheet, master clock, rules, sign-off

*Owner: **WP-24** (gate G-SCHEMA-2). The fields below are in the schema; the packages named in "Read by" build the behaviour. Every field is optional, so a project made by breakdown, or converted from Studio or freeform, is unchanged.*

A real project can arrive with its own shot list (a spreadsheet), locked audio that sets the timing, house rules, and a second person who signs milestones. These fields carry that. "Writes" is who sets the field; "Read by" is who acts on it.

**Shot ids from a sheet.** An imported shot keeps the sheet's id: `S02-030`, `S07b-010`, `S03-020` (`SHEET_SHOT_ID`), beside breakdown's `sc<N>_sh<M>`. A sheet id has exactly one `-` and no `_`, so it can't be confused with a canonical id, a unit built from a shot id (`<shot>_keyframe`, `<shot>_clip`, `<shot>_vo`, `<shot>_lipsync`: `shotUnitId()` / `parseShotUnitId()`), a provider output id (`<unit>-<stage>`, `-2`) or a job id. `isSheetShotId()` tests the **pattern** only; it does not mean "this is a shot" (a ready-made row can have the same form, see cards). Writes: WP-25. Read by: every stage, unchanged.

**Sheet source** (`source {kind: "sheet", id, row?, removed_at?}`, on shots, scenes, assets and bible entries). `id` is the sheet's own id for the row (no `_`); `row` is the 1-based spreadsheet row. Re-import is keyed by `id` (WP-25): text and timing are refreshed, approvals and assets never touched. A row that has left the sheet gets `removed_at` (a timestamp) and is kept, never deleted. Writes: WP-25. Read by: WP-25, WP-29 (shows removed rows). A unit counts as removed when it, or its owner, has `removed_at` (`removedAt(p, u)` in the schema). `listUnits(p, { includeRemoved: false })` and `findUnit(p, id, { includeRemoved: false })` give the live set; the defaults keep removed units, because lookups and the decision folder still need them. No production caller passes `includeRemoved: false` yet: the live-only behaviour is carried by the planners (`planBible`, `planSound`) and the readiness checks calling `removedAt` themselves, and the option exists for future callers. Bible and sound readiness, the sketch and beat boards, the continuity audit, the integrity film-overlap check and check-view's "your move" counts skip removed units. A re-import that changes an approved bible entry's `description` sends it back to `pending-review` with an agent comment, as it does for a shot (WP-24c).

**Imported bible entries.** A sheet token becomes a bible entry **whose id is the token** (`ADA-NOW` is a valid id: letters, digits, `.`, `_`, `-`), with the token in `source.id`. A lighting code becomes a `bible.styles` entry whose id is the code and whose `description` holds the lighting phrase; `shot.lighting` names it (integrity). The style block and negative become the house style entry (WP-25).

**Shot** (`shots[]`)

| Field | Meaning | Writes | Read by |
|---|---|---|---|
| `source` | The sheet row the shot came from (above). | WP-25 | WP-25 (re-import) |
| `film {in_s, out_s}` | Where the shot sits on the master clock, in seconds; `out_s > in_s`. Shots in one scene must not overlap (a shot inside a longer one counts); touching (in = previous out) and gaps are fine. Within the master's length when `audio.master` is set. | WP-25 | WP-23b (timeline), WP-27, WP-28b, WP-29, WP-30 |
| `duration_s` (existing) | When `film` is set too, it must equal `film.out_s − film.in_s` (integrity, to 1 µs). | WP-25 | every stage |
| `part` | Part of the film, e.g. `P7`. Also on the scene. | WP-25 | WP-26 (scope), WP-29 (filter, gate scope), WP-30 (per part) |
| `lighting` | The sheet's lighting code: a `bible.styles` id (integrity). | WP-25 | WP-25 (prompt rebuild), WP-26 |
| `negative` | The shot's negative prompt, rebuilt per shot like `prompt` (the sheet's NEGATIVE). | WP-25 | key frame and motion providers, WP-26 (`require.applies_to: "negative"`) |
| `tier` | `A` hero, `B` standard, `C` simple. | WP-25 | WP-27 (default treatment), WP-30 |
| `framing`, `motion_note` | Free text from the sheet. | WP-25 | WP-27 (moves parsed from the note) |
| `lines[] {id, kind}` | Dialogue lines the shot covers; `id` is an `audio.lines[].id` of the same `kind`. | WP-25 (linked by film time) | WP-28b (spoken lines only), WP-29 |
| `treatment` | `still` · `still-move` · `video` · `lipsync`. **Absent = today's behaviour: every shot gets a `<shot>_clip` unit.** | WP-27 (default from tier; the person picks the video shots) | WP-27 (motion planning), WP-28b, WP-30, WP-23b |
| `move {from_scale, to_scale, x, y, ease?}` | A camera move on the still, in KenBurns's terms (`blocks/compositions/ken-burns.html`): scales are a factor of the frame (1 = whole frame, 0.5–3); `x`/`y` are the drift in pixels of a 1920×1080 frame over the move (negative = left / up). Runs for the shot's whole length. `ease` is `none` · `ease-in` · `ease-out` · `ease-in-out`, absent = `none` (constant speed). **The KenBurns block ignores `ease` today** (always constant speed); a renderer with eases maps them (GSAP `sine.in` / `sine.out` / `sine.inOut`; FCPXML keyframe ease in / out / in and out). | WP-27 | WP-27 (preview), WP-23b (FCPXML keyframes, EDL note) |

**Scene** (`scenes[]`): `part` and `source` as on the shot (a sheet scene: `S02`, `S07b`). Writes: WP-25. Read by: WP-29, WP-30.

**Project**

| Field | Meaning | Writes | Read by |
|---|---|---|---|
| `project.fps` | The timeline frame rate: one of `handoff/timecode.ts`'s labels (`23.976`, `24`, `25`, `29.97`, `30`, `50`, `59.94`, `60`). Absent: chosen at export (`--fps`, default 24). | WP-25 / the person | WP-23b |
| `audio.master {uri, duration_s, sample_rate, start_tc, sha256?}` | Locked audio that is the master clock: every `film` time is seconds on it, 0 = its first sample. `uri` is relative to the project folder and **may go up out of it** (`../Audio/mix.wav`, when the project folder sits next to the audio), or absolute; akuko only reads it. `start_tc` is `HH:MM:SS:FF` (e.g. `00:00:00:00`); when `project.fps` is set, `FF` is below the rate (integrity; without `project.fps`, WP-23b checks it against `--fps`). Every shot, card, line and word time must lie within `duration_s` (integrity). `sha256` notices a changed master. | WP-25 / the person | WP-23b (laid uncut from frame 0), WP-28b (slices), WP-30 |
| `audio.lines[] {id, character?, kind, film_in_s, film_out_s, clip_uri?, text?, words?}` | Dialogue on the master: `spoken` (lip-sync candidate) or `thought` (needs nothing). `clip_uri` is the line's own clip, a path like `audio.master.uri`. `words[] {w, t_s}`: each word's start, seconds on the master clock. Ids are unique. | WP-25 (from the quotes file) | WP-28b, WP-29, WP-30 |

**Assets**

- **`card`**: finished, ready-made material (title, part cards, credits). Not generated, never planned or priced by a stage, placed by `film` time. A card must have `film` and a `file` (integrity).
  - **Id:** `card_<sheet id>`, with the sheet id in `source.id` (`card_S04-020` for `S04-020`, `card_P1-CARD` for `P1-CARD`, `card_CREDITS-010` for `CREDITS-010`). A card's id must not have the sheet-shot form (integrity), so it never looks like a shot.
  - **Status:** recorded at stage `export`, status `pending-review`. **A person approves each card once on the board**, like any other material; code never writes `approved`.
  - **Handoff:** cards are treated like everything else: approved cards are placed at their film time, and the rest are listed as left out with their status.
  - Stored under `cut/cards/` when akuko stores one (`hosts/shared.ts`). Writes: WP-25. Read by: WP-23b, WP-29.
  - *Why a kind, not an origin flag on another kind:* code finds assets by kind or by stage + tag (key frames and clips by stage and tag, references sent to providers by `kind: "reference"`, music and SFX placement by kind). A flag on an existing kind would put finished material in those paths (a "finished" reference would be uploaded to a provider; a "finished" key frame used as a shot's still). A new kind is skipped by every existing path, and every exhaustive map over kinds has to place it explicitly (the compiler checks it).
- **`lipsync`**: the `<shot>_lipsync` unit (stage `motion`, owner = the shot), the same shape as `<shot>_clip`. Writes: WP-28b. Read by: WP-23b (at its recorded `film` span inside the shot's slot, the key frame held around it: WP-32), WP-29, WP-30.
- `film {in_s, out_s}` may be set on any asset; a card needs it. `source` may be set on any asset (a card's sheet row).

**`rules`** (top level; absent = no rules, read through `rulesOf(p)`, which fills the empty defaults). Declarative data only; WP-26 checks every paid job against it **before** the spend gate and refuses a breach. Writes: the person (WP-25 may seed it from the house rules). Read by: WP-26 (guard, `rules/cli.ts check`, doctor); WP-28b (audio uploads).

| Field | Meaning |
|---|---|
| `required` | `true`: a paid call refuses when the rules are missing or invalid. |
| `banned[] {term, scope?, except?, note?}` | A term that must not appear in a prompt or negative (whole word, any case); `except` lists words that contain it and are allowed (e.g. `Gore-Tex`). |
| `require[] {text, applies_to: prompt\|negative, scope?, note?}` | Text that must be in every prompt (`shot.prompt`) or negative (`shot.negative`) in scope. |
| `uploads.allow[] {sha256, label, consent_ref?, for?, slices?, note?}` | Files akuko did not generate may be uploaded only if their **content hash** is listed (64 lowercase hex). `consent_ref` names a `consent[].id`. `for` (bible ids) limits the file to references for those entries, so an allowed photo of one person can't be used for another (absent = any use; WP-26 enforces). `slices: true` also allows time-slices cut from this exact file, e.g. a line cut from the master WAV (WP-28b checks the source file's hash, then uploads the slice). |
| `never_from_photo[]` | Bible entry ids that may only use generated references, never a photo. |
| `exempt[] {shots, skip, note?}` | Shots that skip some rules, e.g. `skip: ["house-style"]` for reference shots. Rule names are WP-26's. |
| `consent[] {id, who, what, date, note?}` | Consents the person holds. Recorded, not verified. |

`scope` is `{shots?, scenes?, parts?}` (any match; the same names as a gate's scope); absent = the whole film. Every id named must exist (integrity; a part exists when a shot or scene carries it).

**People and gates** (R9-5, R9-11). Writes: the person (people, gates); the sign-off record, WP-29's sign-off command. Read by: WP-29 (board, sign-off page).

- `people[] {id, name, role}`: `approver` approves day to day; `signoff` alone passes a gate. The role is `signoff`, not "host": a host is where akuko runs (A/B/C). Ids are unique.
- `gates[] {id, title?, scope {stage?, shots?, scenes?, parts?}, needs: "signoff", signed?}`: a milestone such as `G-LOOK` or `G-PILOT`. Scope ids must exist. Gate ids share the unit-id namespace.
- `gates[].signed {by, role, at, via, note?}` **is the sign-off record**, written by a command (WP-29), never by a view or the fold: `by` is a `people[].id` whose role is the gate's `needs`, `role` is that role, `via` says how it was given (`email`, `in person`, `shared page`). The person running akuko records it on the signer's word: **attested, not proven**. The agent never signs.
- **No decision variant carries a sign-off** (decided for G-SCHEMA-2): the board's decision format, `views/decision.schema.json`, stays as it is. Today's fold ignores `people`, `gates` and `rules`; a board decision aimed at a gate id is refused as `unknown-unit` and not stored (`schema/real-project.test.ts`).

#### Rules guard (WP-26)

*Owner: WP-26. Code: `../rules/` (`check.ts` the checks, `refs.ts` provenance and hashes, `text.ts` matching, `guard.ts` the gate wrapper, `cli.ts` the preflight).*

**Where it runs.** The four paid-stage command lines build their gate as `guardGate(createSpendGate(…), reader, {projectDir, providers})`. `guardedGate({host, providers, level, now, reader?, projectDir?})` does the same in one call; any TypeScript caller that hands a gate to a stage's `run.ts` (host A with the `ClaudeArtifactHost` included) builds it that way, never with a bare `createSpendGate`. The guard's `quote()` and `run()` check the job first. On a breach they return an ordinary refusal and **the wrapped gate is never called**: nothing is priced, reserved, written or sent. `collect()` passes through.
- The codes live in `rules/guard.ts`, not in the frozen gate: `rules-breach` (a rule was broken) and `rules-missing` (rules required but empty, or invalid).
- The callers (`*/run.ts`) report any refusal's `code` and `message` the same way, before reading the cost. The command line prints `Refused (rules-breach): …`, one line per breach.
- The guard reads the project fresh on every call. On B and C it reads through its own host on the same folder: an extra read on the gate's host would move that host's conflict mark. It checks a copy of the job, and hands that same copy to the gate.

**When.**
- No `rules` block: nothing is checked. A `rules` block, even one with only banned terms, turns on every rule below.
- **Text rules run on every job**, manual ones too: a prompt package is what the person pastes into a generator.
- **Reference rules run on paid jobs only** (billing from `providers/config.json`; an unknown provider counts as paid). They are about what akuko itself uploads, and the manual provider uploads nothing.

**What is checked, per job item:**
- banned terms: the `prompt` (for an audio job this is the spoken text: sound puts the narration in `prompt`), the `camera` note, and each ref's `note` (providers put notes into the prompt). **Not the `negative`**: listing a word there is how a prompt avoids it;
- required text: the `prompt` or the `negative`, as the rule says;
- for a paid job, every `ref`: its `uri` (or its asset's `file.uri`) is resolved relative to the project folder (it may go up out of it) and hashed (sha256, streamed). A ref with no file at all (a provider voice id) has nothing to upload and is skipped.

**What an item is about.** A unit that is a shot, or an asset owned by a shot (`<shot>_keyframe`, `<shot>_clip`, a later take), is that shot: its scene, its part (`shot.part`, else the scene's), its bible ids (`refs[]` plus `lighting`) and its subjects (the characters and locations among them). A bible entry, or an asset owned by one, is about that entry.

**Text is normalised before matching** (`rules/text.ts` `foldText`): text, terms and exceptions alike go through Unicode NFKC (fullwidth letters become ASCII, composed and decomposed accents compare equal, a no-break space is a space), lose invisible characters (`\p{Default_Ignorable_Code_Point}`: zero-width spaces and joiners, soft hyphens, the combining grapheme joiner, variation selectors, Hangul fillers), have every dash (`\p{Pd}`) mapped to `-`, and are case-folded in full (`ß` = `ss`, `İ` = `i`). Breach messages quote the folded text.

**Rule semantics**

- **`banned`**: whole word. A match may not touch a letter, digit or combining mark. Spaces, dashes, apostrophes, underscores and punctuation are boundaries: `gore` matches `Gore-Tex` and `GORE's`, not `gorey`. A multi-word term matches across any run of whitespace, dashes or underscores (`kelvo dyne` matches `Kelvo–Dyne`). A match inside a whole-word match of an `except` entry is allowed (`except: ["Gore-Tex"]`). **Plurals and other inflections are separate words: list each form as its own term** (`zorbex`, `zorbexes`). Unscoped terms apply to every job, bible jobs included; a scoped term applies only to shots in its scope.
- **`require`**: the text must be in what is sent, the item's `prompt` (`applies_to: prompt`) or `negative`. Folded substring, whitespace collapsed, the required text's own closing full stop ignored. It applies to **picture outputs of shots** (`keyframe`, `clip`) in scope, not to voice text, bible images or lip-sync. A job that sends no negative breaks a `negative` requirement. *Today the key-frame and motion plans don't send `shot.negative`, so a `negative` requirement refuses every such job until they do.*
- **`scope`** `{shots, scenes, parts}`: any match; absent = the whole film. A scoped rule never applies to a bible job.
- **`exempt[] {shots, skip}`**: the skip names are `banned`, `banned:<term>`, `require`, `require:<text>` and `house-style`.
  - `house-style` skips the `require` rules whose text is part of the house style: the description and notes of the bible style entry `house-style` (the id WP-25 imports the sheet's style block under).
  - Every other `require` still applies to an exempt shot, and so do the banned terms.
  - Reference rules can't be skipped. The preflight and doctor report a skip name that does nothing.
- **`required`**: `true` with nothing to enforce (no banned terms, required text, allowed files or never-from-photo entries) refuses every paid job as `rules-missing`; manual jobs still run. Rules that fail `RulesSchema`, or have a blank term or text, refuse every job.
- **`uploads.allow`**: a ref that is not generated (below) is **external**. It may be sent only if its sha256 is listed. The name and path don't matter: a renamed copy of an allowed file is the allowed file. A remote (`https:`, `mem:`…), missing or unreadable file can't be hashed, and is refused.
- **What a ref is a reference for** is read from the project state, never from the job (a ref's `id` naming a bible entry counts for nothing):
  - in a **bible job**: the entry the job is for, always, plus the entry that owns the ref's asset if that is another one;
  - in a **shot**: the bible entry that owns the ref's asset; else every subject of the shot (a picture attached to a shot counts for every character and location in it).
- **`for`**: an allowed file may be a reference only for those bible ids. With `for` set, every target above must be listed (a ref that is for nothing is refused too).
- **`never_from_photo`**: an external ref whose targets include such an entry is refused, even when its hash is allowed. A **generated** ref for such an entry must also be **verified**: its asset has a sha256 `file.hash` and the bytes on disk still match it. A generated ref without one is treated as unverifiable and refused.

**"Generated", precisely** (`rules/refs.ts` `generatingJob`). A ref is generated when it resolves to an asset whose id is `ref.id`, and whose `file.uri` is the ref's `uri` when the ref has one, and:
- the asset's kind is not `reference` or `card`;
- its `provider` is set and is not `manual`;
- it carries a `job:<id>` tag (`providers/outputs.ts`), and the ledger has an entry with that `job`, the same `provider`, status `done`, and `unit` equal to the asset's id or its owner. The gate writes that entry in `collect()`, after the provider returned the file.

- **or**, for a file made with a connected allowance tool (Canva) and brought back with `ingest --via <service>`: its `provider` is the service, it carries `allowance:<service>` and a `job:<id>` tag, and the ledger has an allowance entry of that service, status `done`, with `allowance.job` equal to that job and `unit` equal to the asset's id or its owner (`spend/cli.ts allowance --job`, or ingest links it). For a `never_from_photo` entry such a file is also refused when it carries `refs:external` (its job gave the tool a reference akuko did not generate, or the refs could not be checked). `rules/cli.ts adopt-allowance` brings older hand-ingested files over once (dry run by default).

A file brought back by hand without `--via` is never generated, whatever the ledger says: the person made it somewhere akuko didn't see. When `file.hash` is a sha256 (the local host records one in `storeAsset`) and the file is readable, the bytes must still match it; a swapped file is refused as `generated-changed`.

**A shot's layout** (`rules/refs.ts` `layoutShotOf`). A ref is a layout when its id is `<shot>_layout`, no asset has that id, that shot has a `layout`, and the ref's `uri` (if any) is the layout's. It is neither external nor generated: the agent made it (a blockout render) and `keyframes/cli.ts layout` recorded its sha256 on the shot, and that record is its provenance. So it needs **no `rules.uploads.allow` entry** (the person does not allow each render by hand), and it is accepted for a `never_from_photo` entry, as a verified generated file is. It is still **hash-checked every time**: the bytes must hash to the recorded sha256 (otherwise `layout-changed`, which can't be skipped), a missing, remote or unreadable file is refused as `uploads`, and a layout is accepted only in a job item for its own shot. An allowance take made from a matching layout is not tagged `refs:external`. **An earlier step of a key frame made from its layout** (`layoutStepOf`): a ref `<key frame>_step<n>` whose uri is that key frame's n-th `layout_steps` entry. It counts as generated when the ledger has a done entry of a paid provider for its job and that key frame (or a done allowance entry linked to its job); otherwise it is refused as `uploads`. It is held to its recorded sha256 (`generated-changed`), refused as `uploads` when missing, and sent only for its own key frame. The text rules also read each manual step's prompt (`JobItem.steps`). The preflight checks every shot's layout the same way. The guard trusts the record: setting a photo of a real person as a layout is the agent's mistake to avoid (`actions/keyframes.md`).

**Slices: the contract for WP-28b.** A time-slice akuko cuts from an allowed file (a line from the master WAV) is a new file with a new hash. Its provenance lives **in the project state, never in the job**. The cutter records each slice as an asset:
- `provider: "akuko-cut"` (`SLICE_PROVIDER`);
- a tag `slice-of:sha256:<64 hex of the source file>@<in_s>-<out_s>` (`sliceTag()` / `parseSliceTag()`), seconds on the source;
- `file: {uri, hash}` with the slice's own sha256. **The cutter must record `file.hash`** (the local host's `storeAsset` does); a slice without one is refused.

The lip-sync job's ref then names that asset (`ref.id` = its id, `ref.uri` = its `file.uri`). The guard accepts the slice when all of these hold:
- the source hash is in `rules.uploads.allow` with `slices: true` (that entry's `for` then applies);
- the slice's bytes are audio or video **by content** (RIFF/WAVE, ID3 or an MPEG frame, an MP4/MOV `ftyp` box, FLAC, Ogg, WebM/Matroska), whatever the extension;
- its `file.hash` is a sha256 and matches the bytes;
- `0 ≤ in_s < out_s`, the source's length is known, and `out_s` is within it: `audio.master.duration_s` when `audio.master.sha256` is the source hash, else the WAV header of a project file (the master, a line clip, an asset) with that hash. An unknown length is refused, so record `audio.master.sha256` (or keep the source among the project's files);
- a WAV slice's own length is within 0.5 s of `out_s − in_s` (lead-in and tail allowed). The lengths of other formats are not measured.

An MP4/MOV file counts as video only for audio/video `ftyp` brands (`isom`, `iso2`, `mp41`, `mp42`, `M4A `, `M4V `, `qt  `, `avc1`, `dash`); image brands such as HEIC and AVIF are refused. The allow-list check comes first, then these.

A `slice-of` note, or anything else in the job, makes nothing a slice. `providers/contract.ts` is unchanged.

**Free preflight:** `node --experimental-strip-types rules/cli.ts check --project <dir> [--json]` checks:
- every shot's own `prompt` (banned and required text), `negative` (required text only), `camera`, `narration` and `script_line` (banned); rows with `source.removed_at` are skipped;
- every dialogue line's `text` (`audio.lines[]`) against the banned terms in scope for the shot that carries it;
- every bible entry's name, description and notes, against the unscoped banned terms;
- every listed reference file as if it were about to be uploaded: each entry's `refs[]`, the `reference` assets attached to an entry or a shot, and each shot's layout.

It prints one line per breach with its shot id (`bible:<id>` for an entry, `line:<id>` for a line no shot carries), and exits 1 on any breach. At run time the guard sees the full prompt a stage builds (its framing text, the bible descriptions, the look), so a run can still refuse what the preflight passed. `rules/cli.ts hash <file…>` prints the sha256 an allow entry takes.

**Doctor** prints the rules line (present or not, the counts, required or not) and how many allowed files are not among the files the project points at: every non-card asset's file, the master and each line's clip, matched by hash. It warns about required-but-empty rules and skip names that do nothing.

**Known limits**
- **Check to read.** The guard hashes a file, then the provider reads it again to upload it. A file swapped in between is sent unchecked. `providers/**` is frozen, so a loader that checks the hash as it reads is a follow-up.
- **Doctor trusts `audio.master.sha256`.** When the master's file is there, doctor uses the recorded hash without re-hashing it (a master can be hundreds of MB). The guard itself hashes whatever a job sends.
- **Look-alike letters** from other scripts (a Cyrillic `о` inside a Latin word) are not mapped, accents still count (`cafe` ≠ `café`), and HTML entities are not decoded: prompts are plain text.

#### Sign-off gates (WP-29)

*Owner: WP-29. Code: `../decisions/gates.ts`, `../decisions/cli.ts` (`signoff`, `signoff-file`, `gates`), `../views/signoff.ts`. Agent rules: `../actions/review.md` §Sign-off.*

- **Two levels.** A person approves units day to day (decisions, folded as above). A gate is passed only when `gates[].signed` names a person whose role is the gate's `needs` (`signoff`). An approver's approvals never pass a gate; a signoff person's sign-off never approves a unit.
- **Only a command writes `gates[].signed`**: `decisions/cli.ts signoff --project <dir> --gate <id> --by <person id> --via "<how>" [--note …] [--at <ISO>] [--replace]` (host A: `signoff-file`, on the saved `akuko/project` doc). It refuses, writing nothing, when the gate is unknown (`unknown-gate`), the person is unknown (`unknown-person`) or has not the gate's role (`wrong-role`), the gate is already signed (`already-signed`), or `via` / `at` is unusable (`bad-input`). `at` defaults to now. Folding never writes it, and no view can (`decisions/gates.test.ts`).
- **Re-signing** (`--replace`) keeps the old record: the new `note` ends with `Replaces: signed by <by> (<role>) at <at> via <via>; note: <old note>`, so a chain of re-signs stays readable in `akuko.json`. There is no unsign command; replacing is the only change.
- **Attested, not proven.** The person running akuko records the sign-off on the signer's word. On host B nothing checks who the signer is; the record says how it was given (`via`).
- **What a gate covers** (`unitsInGate`, used by `gateStatus`, the board and the sign-off page):
  1. In-scope shots: every shot when the scope names no `shots` / `scenes` / `parts`; else a shot whose id, scene, or part (its own, else its scene's) is named.
  2. With no shot filter, every shot, asset and bible entry; with one, the in-scope shots, the assets they own, the bible entries they name (`refs`, `lighting`), the assets those entries own, and the cards whose part is named. A card's part is the part of the first shot that starts at or after it (else the last shot's: end credits).
  3. `scope.stage` keeps only units at that stage: G-LOOK `{stage: "bible"}` is the bible images; G-PILOT `{stage: "keyframes", parts: ["P7"]}` the P7 key frames.
  Rows with `source.removed_at` are never counted; they are listed as removed.
- **Gate status** (`gateStatus`, `decisions/cli.ts gates`): the units in scope, how many are approved / waiting / sent back / not made, and the state: `signed`, `ready` (all approved, not signed), `open`, or `empty` (nothing at that stage yet). It notes a gate signed while units were still open, and units changed (`updated_at`) after the sign-off. **Gates are informational: they never lock or unlock a stage.** The person decides when to move on.
- **Units removed from the sheet** (`source.removed_at`, set by WP-25's re-import; never deleted) are kept for the record and leave review. "Removed" means the unit's own `source.removed_at`, **or its owner's** (the `<shot>_keyframe` of a removed shot; one rule, `decisions/fold.ts#removedAt`). The stage roll-up in folding (`recomputeStages`) **excludes them**, so a removed shot still waiting for review never keeps its stage from `approved`; every fold also re-rolls each stage that holds a removed unit, so a removal alone (a re-import, with no decision) releases the stage on the next fold; a new decision aimed at one is refused (`removed-from-sheet`, with a `Not applied: …` notice) and changes nothing; gates don't count them; the board lists them in a collapsed "Removed from the sheet" group with no decision control and leaves them out of "your move". A decision folded before the row was removed stays as it was. Each paid stage's own readiness check (`bible/plan.ts`, `keyframes/plan.ts`, `sound/plan.ts`: "every shot / entry approved") still counts them; that is outside WP-29 and is a follow-up.
- **The sign-off page** (`views/publish.ts --project <dir> --signoff <gate> [--out <file>] [--images embed|link|none]`) is read-only: no script, no button, no network; check-view reports it SKIP. It shows the units in scope with their pictures, ids and statuses, the house rules, and what signing means, and is sent as a file or a private link. Pictures are embedded up to 3 MiB each and 12 MB in all, then referenced by a path relative to the page; only pictures inside the project folder or its parent (after resolving links) with an image extension are read, anything else is listed as not loaded (`views/signoff.ts`).

#### Lip-sync step (WP-28b)

*Owner: WP-28b. Code: `../lipsync/` (`plan.ts` units, readiness, jobs; `cut.ts` the line audio; `run.ts` the gate flow; `cli.ts`), the slicer in `../sound/wav.ts`. Action: `../actions/lipsync.md`. Provider: WP-28a, `../providers/lipsync/fal/` (lib/providers.md).*

- **Which shots.** A shot whose `treatment` is `lipsync`, or `video` with a spoken line, and that is not removed (`removedAt`). Its spoken lines are its `lines[]` of kind `spoken` that name an `audio.lines[]` entry of kind `spoken`. Thought lines need nothing. A `lipsync` shot with no spoken line gets nothing and `plan` says why. Only the person sets a treatment (WP-27's `treat`).
- **No longer asked for.** Every command works on the current targets only (`currentUnits`). A planned `<shot>_lipsync` whose shot no longer asks for one (another treatment, or no spoken line) is **kept, never deleted**: `plan` and `status` print `<id>: no longer asked for (treatment <x>); kept`, and nothing is cut, priced or made for it (`step --shot` names it and stops). It is **idle** (WP-32), like its line cut: shown, never counted by folding or `refreshMotionStage`, so it does not hold the motion stage open.
- **The review unit** is `<shot>_lipsync`: kind `lipsync`, stage `motion`, owner = the shot, `pending`, no file (the same shape as `<shot>_clip`). The provider fills it in place; it goes to `pending-review`; a person approves it on the board. **Nothing here writes `approved`.** Planning needs the motion stage open (motion's `assertOpen`: every earlier stage approved), or, with `--part`, that part open (§Stages, WP-32): then planning, cutting, pricing and making touch only the part's live shots.
- **Image mode only.** The picture is the shot's approved key frame (`role: 'start-frame'`). Clip mode waits for fal CDN upload (lib/providers.md).
- **The line audio**, a 16-bit PCM WAV, in this order:
  1. the line's own clip (`clip_uri`) as it is (unless the person chose `--from master` for this run), when the shot has one spoken line and the clip is a plain PCM 16-bit WAV that can be read (inside the project folder, or under a folder the person named with `--allow-root` for this run);
  2. a clip in another WAV format (24-bit, float, extensible) that can be read is **copied to 16-bit** (cut whole: a slice of the clip, `@0-<len>`);
  3. else (or with `--from master`) a **slice of `audio.master`**: from the first spoken line's `film_in_s` − 0.2 s to the last one's `film_out_s` + 0.3 s (`PAD_BEFORE_S`, `PAD_AFTER_S`, exported with `expectedAudioSeconds(p, shot)`, the span's length, for estimates), kept inside the shot's `film` span and the master, rounded to whole master frames. **Several spoken lines in one shot: one span covering all of them**, always from the master (clips can't be joined without the gaps between them, which only the master holds). No master: refused with a message naming the lines.
- **The cutter** (`cut.ts` `cutAudio`, run by `plan`): reads each source WAV **once, streamed** (`sound/wav.ts` `sliceWavTo16`, 1 MiB chunks; only the bytes of the ranges are kept), hashes the whole file in the same pass, and converts to 16-bit PCM (integer PCM keeps its top 16 bits: a 24-bit sample `s` becomes `s >> 8`; float is clamped and scaled by 32767; channels and rate are kept). The slice holds exactly the frames `[round(in·rate), round(out·rate))`. It writes `lipsync/cuts/<shot>_linecut.wav` (never over an old cut: `-2`, `-3`…) and records it per WP-26's slice contract: id `<shot>_linecut`, kind `vo`, stage `motion`, owner = the shot, `provider: "akuko-cut"`, tags `lipsync-audio`, `sliceTag(<source sha256>, in_s, out_s)` (the frames the file holds, in seconds on the source) and `lines:<ids>`, `file {uri, mime, hash: <sha256 of the cut>}`, and `film` = the span on the master clock (a master slice). When a job starts, `<shot>_lipsync` gets `film` = the span of the audio actually sent (a master slice), or none (a clip): where the video belongs on the master. **The handoff reads this record** (WP-32) and never recomputes it from today's lines, which may have moved since. The span rule itself is exported as `lineSpan` and is what `setup/estimate.ts` prices by.
- **The cut is reviewed too.** It is recorded `pending-review`, like every file akuko records. **The board has no audio player**: the person listens by opening `lipsync/cuts/<file>` itself, then approves or sends it back on the board. **Every line cut must be approved before the motion stage can be** (folding counts it like any unit at the stage). Its approval is not what lets the lip-sync run. A cut sent back (`needs-rework`) blocks its lip-sync until the line's times or clip change; `plan` then cuts it again (a "Revised: …" comment names the old file).
- **The master hash.** When `audio.master.sha256` is recorded, a master that no longer matches it is refused: nothing is cut. When it is not, the computed hash is used for the slice tags, and `plan` prints it and tells the person to record it: `cli.ts record-master-hash [--replace]` is the only thing that writes `audio.master.sha256` (it refuses to overwrite a different recorded hash without `--replace`).
- **Readiness**: the key frame is approved with a file, and the audio is available (`cut.ts` `resolveAudio`: a usable clip, or the recorded cut whose source and span still match the shot, whose file is there with its recorded hash, and which was not sent back). Re-cuts happen only for units still to be made (`pending`, `draft`, `needs-rework`); a made lip-sync is never re-cut, only warned about.
- **Jobs.** One shot per job, `kind: 'video'`, `output: 'lipsync'`, `count` 1; refs per the WP-28a contract: the start frame, and one `role: 'audio'` ref (`id` = the cut's asset id, or the line id for a clip; `note: seconds=<measured>`); `duration_s` = the measured seconds. `job.model` is set: `chooseLipsyncModel(config, 'image', measured)` unless the person named one (checked: configured, image mode, the line within its limits). The id is `job_ls_<hash8(unit | provider | model | seconds | audio uri@sha256 | still uri@sha256)>_r<n>`: another model, length or file is a new job with a new approval (the gate matches approvals on the id alone). The still's hash is taken from its bytes as they are now (`cut.ts` `stillHashes`), falling back to its recorded `file.hash` only when the file can't be read; with neither the job is refused, never tied to the name alone. The label, which the gate's spend line shows, gives the per-second arithmetic and **names the files that would be uploaded to fal** and where the audio came from.
- **Retry cap**: 3 paid attempts per shot, counted from the ledger exactly as motion counts them (`motion/plan.ts` `paidAttempts`); `--max-attempts` only on the person's words.
- **The gate** is built as the other paid stages build theirs: `guardGate(createSpendGate(…), <second local host>, {projectDir, providers})`. A rules breach is refused before anything is priced (the cut passes only as a slice of a file in `rules.uploads.allow` with `slices: true`; a clip only by its own hash). The provider checks every file when it prices and **throws**; `run.ts` catches a throw from `gate.quote()` or `gate.run()` and reports it as `Refused (provider-refused)`, with the unit put back as it was.
- **Files outside the project** are read only under `--allow-root` folders the person named for that run (the cutter and the provider's `allowRoots` alike). They are never stored: not in `akuko.json`, not in a saved job. A bare `--allow-root` is refused (exit 2). When the audio is a clip outside the project folder, the spend line adds: "a file outside the project; check it holds only speech that may leave your machine (line clips can be cut from an unbleeped reference)" (`OUTSIDE_WARNING`), and the agent reads it to the person, who may choose `--from master` instead. The master is the exception: `audio.master.uri` is the project's own declaration and is read where it says (its slices are still gated by the rules).
- **Results**: the video lands on `<shot>_lipsync` at `pending-review`. Its own audio is never used: the master-clock handoff takes picture only.
- **Stage state.** Motion's one roll-up, `motion/stage.ts#refreshMotionStage` (§5, WP-32): the same answer whichever step ran last. Folding is what approves the stage, over the same units.
- **In the handoff** (WP-32, `handoff/master.ts`): the lip-sync sits on V1 at its recorded span, in whole frames inside the shot's slot; the shot's approved key frame holds the slot before and after it, with the shot's `move` running across the whole slot (each still piece carries its share; `handoff/fcpxml.ts#movePiece`); with no approved key frame those pieces are gaps, listed as left out. A lip-sync with no recorded `film` (made before WP-32, or from a line's own clip, whose lead-in is not known) is placed by `wantedSpan` on today's lines, else at the shot's start, and the export warns either way.

#### Whole-film estimate (WP-30)

`setup/estimate.ts` shows the money still to spend before any of it is spent. Free: it reads `akuko.json` and `providers/config.json`, calls nothing and writes nothing.

`node --experimental-strip-types setup/estimate.ts --project <dir> [--heroes N] [--lipsync-lines N] [--tries low,likely,high] [--part P7] [--image-provider <id>] [--image-model <id>] [--video-model <id>] [--json]`

- **Stages and parts.** Bible, key frames, motion clips, lip-sync and sound, per part (a shot's `part`, else its scene's) and for the film. The bible is film-wide and is left out of a `--part` view.
- **Range.** Low / likely / high from expected tries per unit (default 1 / 1.5 / 3). Clips and lip-sync are capped by the 3-paid-attempts-per-shot rule, and a unit that has already used attempts has fewer left; a unit at the cap is left out with a warning.
- **Left out.** A unit whose asset already has a file (approved or waiting for review) is made and costs nothing more; removed rows (`source.removed_at`, the `decisions/fold.ts#removedAt` rule) are skipped. What is already spent is read from the ledger and shown against the cap with what failed or is in flight; it is not counted again.
- **Counts by `treatment`**: `treatmentOf` imported from `motion/treatment.ts` (WP-32; the test still pins the table): tier A `still-move`, B `still-move`, C `still`; no tier and no treatment is today's behaviour (a clip) for a hand-made project, `still` for an imported sheet shot. Only `video` shots, and shots with no tier and no treatment, are priced as clips. Lip-sync is priced for shots whose treatment is `lipsync`, or `video` with a spoken line; a tier-A shot with a spoken line is only *flagged* as a candidate.
- **Overrides.** `--heroes N` replaces the number of clips: explicit video shots first, then tier A, B, no tier, C, in film order (never a `lipsync` shot). `--lipsync-lines N` replaces the number of spoken lines lip-synced: lines of `lipsync` shots, then `video`, then tier A, then the rest, in film order. A count larger than what exists is capped and warned.
- **Prices** come from `estimateFromConfig` (read-only): the image provider for bible and key frames, which is **never defaulted**: `--image-provider` (with `--image-model`), else the most recent paid (non-manual) ledger entry on a bible or key-frame unit, else the provider of the most recent bible or key-frame asset, else the command **refuses** and asks for the flag (a guess cheaper than the real provider hides an overrun); the output says where it came from. The video model is the same: `--video-provider` / `--video-model`, else a paid clip of any video provider in the ledger or assets, else `fal-video`'s config default, stated, with each provider's clip lengths (`providers/video-limits.ts`) for clips with the motion stage's "cover the shot" length fit, `fal-lipsync` through `chooseLipsyncModel` (image mode, **one span per shot** covering its chosen spoken lines, by the lip-sync step's own rule imported from `lipsync/plan.ts`: `PAD_BEFORE_S` before the first, `PAD_AFTER_S` after the last, clamped to the shot and the master; a line no shot carries is priced alone by the same rule; billed seconds as the provider bills them), and text-to-speech per character, which is 0 when `audio.master` is set. Music and sound effects are never priced. A shot longer than the model's longest clip is priced as `ceil(length / longest)` clips and named in a warning. A model that cannot be priced is a warning, never a guess.
- **Output.** Plain lines, or `--json` (`prices.source.images` / `.video` say where each price came from). Any over-budget verdict is printed first, at the top, and kept in Warnings. Writes: none. Read by: the `status` and `setup` actions.

#### Treatments and moves (WP-27)

*Owner: WP-27. Code: `../motion/treatment.ts`, `../motion/treat.ts`, `../motion/moves.ts`, `../motion/cli.ts` (`treat`, `moves`), `../motion/plan.ts`. Agent rules: `../actions/motion.md` §Treatments.*

- **Default table** (`DEFAULT_TREATMENT`, `treatmentOf`): a shot's own `treatment`, else by `tier` (A `still-move`, B `still-move`, C `still`), else none (today's behaviour). Paid treatments (`video`, `lipsync`) are opt-in: only `treat`, on the person's words, sets them. `isHeroCandidate` (tier A) and `isLipsyncCandidate` (tier A with a spoken line) only flag.
- **Planning.** `planMotion` makes `<shot>_clip` only for `wantsClip` shots (`video`, or no tier and no treatment). Status, jobs and stage state read `liveClips`, which leaves out clips of removed shots (`decisions/fold.ts#removedAt`); keyframes plan, status and readiness skip removed shots the same way.
- **Imported shots with no tier** (`source.kind === 'sheet'`, no usable `tier`, no `treatment`) are `still` (`treatmentOf`, `isUntieredImport`): never a paid clip by accident. Only hand-made projects keep "no tier = a clip per shot". `plan` warns and lists them.
- **Idle clips.** A planned clip whose shot is not a video shot (`activeClips` / `isIdleClip`; `motion/stage.ts#isIdleMotionUnit`) is kept but never a candidate (default, `--scene`, or explicit `--units`, which is refused), and never holds the stage back: folding and `refreshMotionStage` leave it out like a removed row (WP-32), the board shows it as idle and leaves it out of "your move", and an approved paid job whose units are all idle shows as idle, not as queued work (the money still counts it as the spend gate does). `status` marks it idle.
- **One treatment shape.** `treatmentOf`, `isUntieredImport`, `wantsClip` and `wantsMove` all take `TreatmentInput` (`treatment`, `tier`, `source`), so no caller gets two answers for one shot.
- **Clip offsets.** As a clip's job starts, the clip records `film` = its shot's slot at that time (`recordClipFilm`; shorter when the clip is). The handoff places a clip at its shot's start and warns when the recorded start differs from the shot's by a frame or more (the shot moved since).
- **`treat`** writes `shot.treatment` only: free, no ledger. **Nothing is ever deleted**: off `video`, the shot's planned clip is kept in any state (file, ledger entry, pending spend, comment) and marked idle; back to `video`, `plan` reuses it.
- **`moves`** parses `motion_note` (first clause) into `shot.move`; `--apply` writes only where `move` is absent. Scales stay at or above 1 so a drift never shows the frame edge. Sign: the schema's, negative x = the picture drifts left, negative y = up. A focus pull is not a move; a blank note on a `still-move` shot warns.
- **Negatives.** Key-frame and clip job items send `negative: shot.negative` when set, so `require … applies_to: negative` is checked against the shot's own negative. No provider has a native `negative_prompt` field: the negative reaches the model as an "Avoid: …" line in the prompt text.

## Open questions

*Anyone may append one line per question, with their WP id.*
