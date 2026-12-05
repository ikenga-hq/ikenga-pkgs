---
name: motion
description: Turn key frames into clips or HTML scenes.
domain: content
ux_mode: approve
run:
  kind: chat_prompt
  prompt: |
    Load actions/motion.md from the akuko skill and follow it.
    Run host detection first (lib/hosts.md) and obey the review and spend rules in SKILL.md.
triggers:
  - kind: manual
depends_on: []
requires_capabilities:
  - fs
  - network
  - secrets
  - sidecar
  - chat
---

# action: `motion` — turn approved key frames into clips

**Loaded when**: every stage through the key frames is approved and the user runs `/akuko motion`.

**Reads first**: `../lib/state.md` (§5 motion, §Status transitions, §Decision folding), `../lib/hosts.md`, `../lib/spend.md`, `../lib/providers.md`.

**Stage**: `motion` (5) · **paid** (spend gate before every generation; video is priced per second) · free with the manual provider. Never approves.

**What is judgement and what is code.** Which clips exist, the start frame, the length, the prompt text, the job id, the retry count and every status move are code in `../motion/` (tested). Yours: the **audit** of each clip before it goes to review, what to tell the person, and handing the person the right thing at each gate. **Never write a status or an id yourself, and never call a provider directly: only `gate.run()` does.**

HTML scenes (titles, graphics) are not part of this action yet. This action makes image-to-video clips only.

## Treatments: which shots get a paid clip

A shot's `treatment` decides its motion (`../motion/treatment.ts`, defined once). **Paid treatments are opt-in.** A shot with no `treatment` gets the default for its tier:

| Tier | Default treatment |
|---|---|
| A | `still-move` (a hero candidate: flagged, never made paid by default) |
| B | `still-move` |
| C | `still` |
| none | a hand-made project: today's behaviour, a clip for every shot. A shot **imported from a sheet** with no (or an unreadable) tier is `still`: never a paid clip by accident (`plan` lists them) |

`plan` makes a `<shot>_clip` unit only for `video` shots, and for shots with no tier and no treatment. `still`, `still-move` and `lipsync` shots get none, and the stage never waits on them. Shots removed from the shot list are skipped.

**`treat` is the person's choice.** `node --experimental-strip-types ../motion/cli.ts treat --project <folder> --shot <id>[,<id>...] --as still|still-move|video|lipsync` records it. It is free, but **run it only on the person's own words** ("make S02-030 a video shot"): never promote a shot to `video` or `lipsync` because it is tier A, looks important, or has a spoken line. You may *say* a tier-A shot is a hero candidate or has a spoken line (a lip-sync candidate), and ask. **Nothing is ever deleted.** Moving a shot away from `video` keeps its planned clip whatever state it is in (a file, a paid attempt, a pending spend, a comment) and marks it idle ("planned clip kept, idle while the shot is `<as>`"). An idle clip is never a candidate for a paid job (an explicit `--units` on it is refused: "treat it `video` first"), never holds the stage back, and `status` shows it as "kept, not a video shot". If the shot goes back to `video`, `plan` reuses it. `plan` and `status` also print the candidate flags ("S02-030: tier A, spoken line, a lip-sync candidate; the person decides"); say them to the person and ask, never act on them. When no shot is a video shot, `plan` says so and plans nothing.

**Moves are free.** For `still-move` shots, `moves --project <folder>` lists the camera move parsed from each `motion_note` ("Slow push-in" 1.00 to 1.08, "Slow pull-back" 1.08 to 1.00, "Lateral drift" 40 px at scale 1.06, "Hold" none; anything else is no move, with a warning). `moves --apply` writes them, only onto shots with no `move` yet, and never replaces one. No approval is needed: the person reviews the moves in the editor. Left, right, up and down in a note are the direction the picture drifts in the frame (the schema's sign: negative x is left, negative y is up); a focus pull is not a move; a `still-move` shot with no note gets a warning and no move. Tell the person about every warning.

## Lyric videos and visualizers: made here, at no provider spend

In a `music-video` project a shot whose kind is `lyric-card` or `visualizer` (its `intent`; set in the breakdown proposal) is **not** sent to a video model. It is rendered on this machine with HyperFrames from its approved key frame (`../motion/local.ts`, blocks `lyric-card` and `visualizer`), costs nothing, and writes no ledger entry. `treatmentOf` counts it as `still`, so `plan`, `step` and the estimate leave it alone. A shot with a `treatment` of its own (a person's word, `treat`) is not one: `treat --as still` opts a shot out, `--as video` makes it paid.

```
node --experimental-strip-types ../motion/cli.ts local --project <folder> --dry-run     # what would be made, and what each waits for
node --experimental-strip-types ../motion/cli.ts local --project <folder> [--shot a,b] [--hf <hyperframes.mjs>] [--browser <chrome>]
node --experimental-strip-types ../motion/cli.ts typography --project <folder>           # add the type style entry, show it
```

- **Lyric video.** Each lyric line (`lyric-<n>`) that overlaps a lyric-card shot becomes a card over the key frame, with the shot's move. A card is on screen from its line's in time to its out time, both on the master's frames (`round(seconds x fps)`, the grid the export uses), so every card is within one frame of its line. A line that runs past a shot's end is clipped there and carries on in the next shot.
- **Visualizer.** The key frame pulses on the beat grid (`audio/beat-grid.json`, read with `readBeatGrid`): each beat scales and glows it, a downbeat harder, and it sways out and back once over the shot. Every beat starts and ends at rest, so the loop's state at its end is its state at its start. The file runs one frame past the loop, so **its last frame is its first**. It needs the grid; without one it waits and says so. It loops a still: a short clip as the base is not made yet.
- **Output.** `<shot>_clip` (kind `clip`, provider `hyperframes`, stage `motion`, tags `local-treatment`, `treatment:<kind>`, `render:<key>`), at `pending-review`: **only a person approves it**. The rough cut and the Resolve export place an approved one like any clip; an unapproved one shows its key frame. A clip that was not made here is never overwritten. A unit is made again only when something it depends on changed (key frame, lines, grid, type style) and it is not approved; an approved one is reported as changed and left for the person to send back.
- **Typography.** The type style is a bible style entry with role `typography` (`type-style`), added at `pending-review` the first time cards are made. **Final lyric renders wait until a person approves it** (`local` says so; `--draft` renders a quick preview into `motion/drafts/<shot>_draft.mp4` at the draft rate, which is never recorded). Its notes are `key: value` lines (`font`, `weight`, `size`, `color`, `case`, `align`, `position`, `shadow`, `fade`) and can be changed freely; only the vendored fonts are used (Latin, Latin Extended and Vietnamese, so Yoruba and Igbo dot-below letters set properly; `local --dry-run` warns about any other script, which would fall back to a system font). A render shorter than the shot is refused and not recorded. A line clipped at a cut does not fade there; it fades only at its real in and out. It makes no lookbook, and never enters a key frame's prompt. The cards use it as it stands; the person approves it on the board.
- **Rendering needs HyperFrames and a Chrome** (`/akuko setup`, `HYPERFRAMES_BROWSER_PATH` on Windows). It cannot run on claude.ai (host A); the plan, the cards' times and the beat tweens are still shown there by `local --dry-run`.

## The technique

One clip per shot, made one shot at a time. The start frame is the shot's **approved key frame**; the prompt is the shot's own written action, camera and camera move. Nothing is invented: a shot with no written action gets only small natural movement. A shot with no duration is refused (set one on the shot).

## Where the stage is tracked

The unit is one planned asset per shot (`sc1_sh1_clip`, kind `clip`), owned by the shot. The shot and its key frame are never touched. A person approves a clip on the board (a decision, folded); folding is the only thing that writes `approved`. See `../lib/state.md` §5.

The stage state is one roll-up shared with lip-sync (`../motion/stage.ts` `refreshMotionStage`): it counts the clips of video shots, the lip-syncs still asked for and their line cuts, and the units a shot asks for that are not planned yet. A clip made here (a lyric card or visualizer) is an active unit: it holds the stage open until approved. A clip whose shot is no longer a video shot is **idle**: kept, shown as idle, never counted, never made. When nothing is left to make (even when no shot is a video shot at all) the stage is `in-review`.

## Piloting one part first (`--part`)

On a film imported from a sheet (shots carry a `part`), one part can make its clips before the rest of the film's key frames are approved: `plan --part P7`, `status --part P7`, `step --part P7 …`. `parts` lists every part as open or not, and why.

- **A part is open** when the stages before the bible are approved (intake, breakdown **and sketch**, project-wide, exactly as whole-project opening needs; there is no path that skips sketch), every live shot in the part has an approved key frame, and every bible entry those shots use is approved (a shot that names no style uses the film's look: every style entry). This is worked out from the approvals each time; nothing is stored, and nothing is approved for the person. Never suggest approving key frames in bulk to open a part: each is the person's decision.
- **Not open:** the command refuses and names what is missing ("P7 is not open for motion: 3 key frames not approved (S07-030, S07-040, …), 1 bible entry not approved (LOC-x)"). Pass that on and stop.
- **A scoped run touches only that part's live shots**: planning, pricing and making. Paid jobs still go through the rules guard and the spend gate exactly as without `--part`.
- **The stage stays `locked`** until every key frame of the film is approved. The part's progress is on its units: `status --part P7` and `parts` show it, and so does the board. Tell the person the stage reads locked on purpose.

## Steps

All commands: `node --experimental-strip-types ../motion/cli.ts <command> --project <folder>` (B and C: the command line uses the local folder host).

**On host A (claude.ai)** the commands run in the chat's workspace on a working copy of the board's project (`AKUKO_HOST=A`), and a paid direct API runs only under R-11 (`../lib/spend.md` §Host A), in this order. Never skip or reorder a save:

1. ArtifactData `get` `akuko/project` → `<work>/akuko.json`; Artifact `read` the reference files the step needs into `<work>/downloads/`; `../hosts/workcopy.ts localize --project <work> --media <work>/downloads`.
2. `step --provider <id> …` (no key, nothing sent): the spend line and a `pending_spend` entry. `workcopy.ts restore --project <work>`, ArtifactData `set` `akuko/project` (`if_version`). Post the line, wait for `approve <amount> USD`, fold it, save the folded project.
3. `../scripts/probe.ts <provider id>`: if BLOCKED, tell the person the domains to allow and stop. Otherwise give the key disclosure (`../lib/spend.md` R-11) and wait for "use my key for this chat" and the pasted key.
4. Refresh the working copy (1). `<KEY_ENV>='…' node … step --provider <id> … --key-source pasted-this-chat --phase reserve`: the reservation is written, nothing is sent. `restore`, then ArtifactData `set` (`if_version`). **The board now holds the reservation.**
5. Same chat, within 15 minutes, with the same `step` options as the reserve: `<KEY_ENV>='…' node … step … --key-source pasted-this-chat --phase send`. It sends that reservation once and collects (`collect --job <id>` with the key set if it is still running).
6. `workcopy.ts uploads --project <work>`: upload each new file with Artifact `publish` (`asset: true`), map local uri → url, `restore --uploaded <map>`, ArtifactData `set` (`if_version`). **The board now holds the result** (also after a failure).

The key lives only on those commands' environment, never in a file, the project, the board or the ledger, and is never repeated back. A reservation that outlived the chat is not sent (`reservation-stale`): the person checks the provider's dashboard, and only on their words run `--phase release`.

Making clips with a connected tool that uses the person's plan allowance (Canva on claude.ai) is not free: before **each wave**, post the allowance line and wait for the exact OK, record every generation with zero money and a units count, and keep Canva's own confirmations for the person to answer (`../lib/spend.md` §Allowance).

0. **Fold decisions first** (`../decisions/cli.ts fold`). Tell the person what the report says, including every rejected decision. If the stage is locked, say which earlier stage is waiting and stop, unless the person asked to pilot one part (`--part`, above).
1. **`plan`**: one planned clip per video shot. Safe to repeat. It also lists any shot already at the retry limit.
2. **`status`**: one line per clip with what it waits for (a shot whose key frame is not approved is `blocked`), its paid attempts and the money spent on it.
3. **Choose the provider** (config and the person decide, not you): `manual` (free; hosts A, B, C), or a paid direct API (hosts B and C; host A only under R-11 above): `fal-video` (Kling and Seedance on fal; `FAL_KEY`), `gemini-video` (Google's Gemini Omni Flash, the Gemini API's replacement for Veo; `GEMINI_API_KEY`; always makes sound), `kling-video` (Kling's own API; `KLING_ACCESS_KEY` + `KLING_SECRET_KEY`; a prepaid Kling package) or `byteplus-video` (Seedance on BytePlus ModelArk; `ARK_API_KEY`; the model activated in the ModelArk console). A paid provider needs its key and a budget cap from `/akuko setup`. A model listed as **price unverified** in config cannot be priced or run; the command says so. A missing key is reported as a setup problem before anything is estimated, sent or counted; a missing budget is refused with the setup pointer.
4. **`step --provider <id>`** makes the next job, by default **one shot**:
   - **Paid:** it prints the spend line with the arithmetic (for example `5 s x 0.07 USD/s = 0.35`). **Show it to the person and wait.** Nothing has been sent. The person approves on the board (or replies in the exact words of the line, `approve <amount> <CURRENCY>`); fold, then run `step` again. It then runs, records the clip and marks it `pending-review`. A declined spend sends nothing. `--scene <id>` or `--units a,b` batches several clips into one job with one approval for the total, only if the person asks.
   - **Manual:** it prints the prompt package (the prompt, the start-frame file to attach, the length, the camera, the name to save as) and saves the job. Give it to the person. They bring the clip back by attaching it or dropping it in the folder: `ingest --job <id> --unit <clip id> --file <path> [--actual <cost they report>]`. No key or budget is needed. Ingest stores the file as it is, then (code, not judgement):
     - **Length.** It reads the clip's length from its header and compares it with the shot's `duration_s`. A clip shorter than the shot prints, and adds as an agent comment on the clip, "Clip runs 3 s; the shot is 3.5 s: the last frame needs holding for 0.5 s at assembly" (the Resolve export leaves that time empty; akuko never stretches or freezes a clip). A clip more than 0.5 s longer gets "the export uses its first 6 s and cuts the last 2 s". It never refuses: tell the person, who decides whether to make a longer clip, hold the frame, or change the shot in breakdown.
     - **Sound.** A clip with a sound track keeps it, and when ffmpeg is on the PATH its sound is also copied to `sound-incoming/clip-audio/<shot>_clip-audio.wav` (never over an earlier one: `-2`, `-3`…). That WAV is not an asset and moves no status; the sound stage can use it for effects or room tone. No ffmpeg: one line says so. `--no-keep-audio` skips the copy.
     - **A clip that already has a file** is refused, naming it, unless the person sent it back (below). Do not work around the refusal.
     - **Then look at it** (judgement): flag what is wrong in the clip (`review/flags.ts add`) and put each flag to the person in chat at once (`actions/review.md` §3b "In chat").
5. **Say what the command told you.** Each model makes clips of set lengths: Kling 2.5 Turbo and 2.6 make 5 or 10 s (on fal and on Kling's own API), Kling 3.0 3 to 15 s; Seedance 2.0 (and 2.0 Fast) any whole second from 4 to 15 s, Seedance 2.5 from 4 to 30 s (on fal and on BytePlus); Gemini Omni Flash 3 to 15 s, 16:9 or 9:16 only (`--model`, with a variant such as `bytedance/seedance-2.0/image-to-video#720p` or `kling-v3#pro`; ids and per-second prices are in `../providers/config.json`). By default the clip **covers the shot**: the shortest length that is at least as long (on Kling a 6 s shot gets a 10 s clip, a 5 s shot a 5 s clip; on Seedance a 6.2 s shot gets 7 s and a 3 s shot 4 s), because a short clip cannot be stretched in the editor while a long one is trimmed there. The spend line shows what is billed beyond the shot ("10 s billed for a 6 s shot"). If the person wants to spend less, `--fit nearest` takes the closest length instead (a 6 s shot gets 5 s); tell them it can be shorter than the shot. A shot longer than the model's longest clip gets the longest, and the command says so. Also pass on that sound is off. Do not choose `--fit nearest` yourself.
6. **Audit each clip** before telling the person it is ready: it starts from the key frame, characters and place do not change, the motion matches the written action and camera move, no morphing, no text. If one fails, say what is wrong and offer another try (paid: a new approval, and it counts against the limit below). Do not hide a bad clip.
7. **Stop at the review gate.** Everything made is `pending-review` and the stage is `in-review`. The person reviews each clip on the board. Don't call anything approved.
8. **After the person's answers**: fold, `sync`, then `step` again for the next shot.

## Same-angle continuity chain

Clips that share a camera angle must start from where the last one ended, or the set, props and faces jump between cuts. Example: in a two-person café scene the chains might be "first character single", "profile two-shot" and "second character at the booth".

1. **Angle groups.** Group the shots by camera angle. If the shots carry an `angle` (`../profiles/film/breakdown.md`), the chain is the shots of one `angle` in shot order; otherwise group them yourself and tell the person the groups.
2. **Before each clip (the default for every shot after the first in a chain):**
   - Take the last frame of the previous approved clip in the same angle: `ffmpeg -sseof -0.1 -i prev.mp4 -frames:v 1 -update 1 end.jpg`.
   - Make this shot's start still by **editing that end frame**, literally: keep everything in it and change only this shot's action, in one sentence ("he now holds the cup in both hands"; "she has turned to the window"). Use the edit prompt of `keyframes.md` §Continuity rules (rule 4). Do this even when the key frame made from the blocking and references looks close: an edit of the end frame keeps the set, props, light and faces exactly; a fresh generation never quite does.
   - Get the still approved, then make the clip.
   - Generate from the blocking and references only for the **first** shot of a chain (no approved clip from that angle yet), or when the person asks for a fresh take.
3. **One-off angles** borrow from the nearest matching frame (for example the plate from the previous clip that shows it).
4. **Hidden faces.** If the start frame hides a face (hands or a napkin over it), the model invents one. Use Start + End frames: take a bad take's last frame, correct the face from that angle's previous clip, and set it as the End frame.
5. **Clip prompt template:**
   - "locked-off static camera, no camera move";
   - fixed character traits (for example "SHORT neatly trimmed beard");
   - the list of props to keep exactly as in the start frame;
   - "no other people/tables, no text, no music".
6. **Length.** Pick the model length at or above the planned shot length (3 s or 5 s). Assemble trims to the plan. Some tools have a floor (Google Flow's shortest clip is 3 s):
   - **Shot shorter than the clip:** the shot is cut from the clip's start. That works when the key frame is the shot's first beat; if the action the shot needs comes later in the clip, say so.
   - **Shot longer than the clip** (a 3.5 s shot on a 3 s clip): `assemble rough` holds the clip's last frame for the rest, and the Resolve export leaves that time empty (akuko never stretches a clip). Ingest says so in a comment on the clip (step 4). Tell the person when a shot will end on a held frame, so they can choose a longer clip instead.
7. **After download:** keep the file as it came, sound and all. Clips from Google Flow and Gemini Omni Flash come with sound (room tone, small effects such as cutlery, steam, a door) that can become the film's effects and room tone. Do not strip it before ingest: ingest stores the clip unchanged and copies its sound out to `sound-incoming/clip-audio/` (step 4). Build a 4–6 frame contact strip and check it against the start frame. Flag any readable text (menus, signs) when asking for approval.

## When a clip is still running: `collect`

A paid job is saved as soon as it is submitted. If `step` ends with "still running" (the provider has not finished, or reading or downloading the result failed for now), the money is reserved and nothing is lost: run `collect --job <id>` (the id is in the message; it is safe to repeat) until it finishes, then tell the person the clips are ready for review. Do not run `step` again for it. If `collect` keeps failing with the same message, stop and tell the person what it says.

## After a failed run

If a run fails (the provider refused it, the request failed, no clip came back), **tell the person what failed, in the command's words, and get their go-ahead before running `step` again.** Running it again retries the same job under the approval the person already gave, with no new spend line, so the person's go-ahead is the only check left. A batch (`--scene` / `--units`) can partly fail: the clips that were made are recorded and billed, and the command prints `NOT MADE: <clips>`. Those stay draft and were not billed. Tell the person which, and only if they agree run `step` for them: that is a new job with its own spend line and approval.

## Sound

Clips are made **silent** by default; sound has its own stage. A clip that comes with sound anyway (Gemini Omni Flash always makes it; Google Flow clips have it) is ingested as it is: ingest copies its sound to `sound-incoming/clip-audio/` for the sound stage (§Same-angle continuity chain, step 7). If the person asks for the model's own sound, pass `--audio`. It costs more (a different price in config), it changes the job, so it needs a fresh approval, and not every model has it (the command says so). Do not turn it on yourself.

## The retry limit

Video is priced per second, so a retry loop is where money goes. Each shot may have **3 paid attempts**. An attempt is a call that **cost money**: a finished clip at its price, or a failed call that reports a cost. A call that never reached the provider (no key, a rejected request, a refused frame) is not an attempt and nothing is said to have been spent on it. Manual takes do not count. The 4th is refused: the message gives the count and the money already spent on that shot. **Stop and tell the person** both numbers. Pass `--max-attempts <n>` (one more than the count, for one more try) **only if the person asked for more tries in their own words**. Never raise it on your own to get past a refusal, and never because a clip looks bad to you.

## When a person sends a clip back

Folding turns it into `needs-rework` with their words. Run `step --units <clip id>` for it: the old file is cleared (it stays stored; the "Revised: ..." comment says where), their words are added to the prompt, the new take fills the same asset (job `..._r<n+1>`), and it goes to `pending-review` again. A paid regeneration needs a new approval and counts toward the limit.

With the manual provider the person may already have a new clip. Once the clip is `needs-rework`, `ingest` it (into the new job or the one that made the old take): it fills the same asset, the old file stays stored, a "Revised: …" comment says where, and the clip goes to `pending-review`. A clip that has a file and was **not** sent back (waiting for review or approved) is refused with a message naming it: ask the person to send it back first (Request changes), then ingest again. Only on the person's word, `--new-take` keeps the file as an extra take instead: its own asset `<clip>-motion` (`-2`, …) waiting for review, while the clip keeps its file, status and comments. The take never holds the stage open, whether the person approves it, sends it back or leaves it; approving it does not replace the clip. To use it as the clip, the person sends the clip back and you ingest that file again.

## Rules check

When the project has `rules` (`../lib/state.md` §"Rules guard (WP-26)"), every job is checked against them before the spend gate: banned terms (not in the negative prompt) and required text in the clip prompt (it carries the shot's own `prompt`), and for a paid job the start frame by its content hash. An approved key frame that akuko generated passes; a key frame brought back by hand is an outside file and needs its sha256 in `rules.uploads.allow`. This stage sends the shot's `negative` (when it has one), so a `require` rule on the negative prompt is checked against it. A breach prints `Refused (rules-breach): …`, naming each rule and the offending text or file; `rules-missing` means `rules.required` is set but no rules are recorded. Nothing was priced, sent or spent, and a refused job is not a paid attempt. **Tell the person what it says and stop.** Don't reword a prompt, swap the start frame or edit `rules` to get past it: the person decides. Before a paid run, run the free preflight, `node --experimental-strip-types ../rules/cli.ts check --project <folder>`, and show the person anything it lists.

## Limits to know

- Every video provider makes clips of set lengths (above). `fal-video` makes (Kling 5 or 10 s; Seedance whole seconds, 4-15 s on 2.0 and 4-30 s on 2.5, billed per second at the resolution the model id names; Seedance's sound costs the same as silence, but sound stays off unless the person asks), takes the key frame as its only start frame and follows the key frame's own aspect ratio. A shot longer than the model's longest clip gets the longest and needs another clip or a cutaway.
- A key frame that is a local file goes to fal inline, as a base64 data URI. fal documents no limit for data URIs, but a very large PNG may be rejected; if a clip is refused for that reason, tell the person and make the key frame smaller rather than retrying.
- A clip a provider refuses or fails stays `draft`; say so, and nothing is recorded as made.
- A key frame that changes after a clip was made from it is not flagged yet; if the person sends a key frame back, ask whether its clip should be redone.
- Changing the model, length or sound is a new job and needs a new approval.
- A clip records where it sits in film time (`film`, the shot's slot when it was made) as its job starts. The Resolve handoff places it at the shot's start and names it if the shot has moved since.

## Rules it inherits

- Detect the host first; read and write the project only through the host adapter (`../hosts/`).
- Fold decisions before doing anything else (`../lib/state.md` §Decision folding).
- Ends at a review gate: units go to `pending-review`; only a person moves them to `approved`. Never auto-advance.
- No paid call without an estimate, a budget cap and an explicit OK from a person; every generation goes through `gate.run()`.
