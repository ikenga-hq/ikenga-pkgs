---
name: assemble
description: "Preview the film as an animatic, render a rough cut with sound, put the rough cut up for review, send one shot back from it, and lock picture on the person's exact words. Free."
domain: content
ux_mode: approve
run:
  kind: chat_prompt
  prompt: |
    Load actions/assemble.md from the akuko skill and follow it.
    Run host detection first (lib/hosts.md) and obey the review and spend rules in SKILL.md.
triggers:
  - kind: manual
depends_on: []
requires_capabilities:
  - fs
  - sidecar
  - chat
---

# action: `assemble` — preview the film, render a rough cut, review it, lock picture

**Loaded when**: the person wants to watch the film so far ("make an animatic", "let me see it with the timing", "preview", "make a rough cut", "cut it together with the voice-over"), or runs `/akuko assemble`.

**Reads first**: `../lib/state.md` (§7 assemble), `../lib/hosts.md`.

**Stage**: `assemble` (7) · free. Never spends, never approves, never marks a stage done.

| Route | What | Writes to the project |
|---|---|---|
| `assemble preview` | An animatic preview from the approved key frames, timed to the shots, silent | Nothing (a by-product) |
| `assemble rough` | A rough cut: approved clips, else key frames, conformed to the shots, with the approved voice-over, the project's approved music and effects where they are placed, and any music, room tone or effects the person points at | Nothing (a by-product) |
| `assemble roughcut` | The project's own rough cut as **one review unit**, `roughcut`, at `pending-review` (hosts B and C) | The `roughcut` unit and its file |
| `assemble send-back` | The person sends **one shot** back from the rough cut, in their words: that shot's picture goes back to its own stage | Two decisions |
| `assemble lock` | **Picture lock**, recorded only on the person's exact words "lock picture", on the approved rough cut | One decision |

## `assemble preview` — free animatic preview

What it makes: every live shot in film order, holding its **approved** key frame for exactly the shot's `duration_s`, with a gentle move **only where the shot asks for one** (its still move, else its motion note, else its camera move such as `push-in`, else a camera note such as "slow dolly in"; static shots hold, and fast moves such as a whip-pan are never made). A shot whose key frame is not approved yet is **black** for its length, so the timing stays the film's. Silent, 1280 x 720 for 16:9 (two thirds of the export frame), one MP4. The picture comes from the same move renderer as the Resolve export (`../handoff/render-moves.ts`). Code: `../assemble/preview.ts`, `../assemble/cli.ts`.

**It is a preview, not stage output.** It is never a review unit: no unit, asset, decision or ledger entry is made, nothing in `akuko.json` changes, and no stage moves (`stages.assemble` stays as it is). Say that to the person in those words every time, along with which shots were black and why.

Steps:

0. **Fold decisions first** (`../decisions/cli.ts fold`, `../lib/state.md` §Decision folding) so the preview uses what the person approved last. Tell them what the fold reported.
1. **Dry run**: `node --experimental-strip-types ../assemble/cli.ts preview --project <folder> --dry-run`. It prints one line per shot (length; key frame and move, or black and why), anything left out (a shot with no duration), and the notice. Show the person the black shots before rendering.
2. **Render**: the same without `--dry-run` writes `<project>/cut/preview/animatic-preview.mp4` (`--out <file>` to put it elsewhere; `--fps`, default 24). Without ffmpeg it writes nothing and says so; the timing list is still the answer.
3. **Hand it over** with the notice: what it is, and that it is not saved to the project or reviewed. Offer `assemble rough` for a cut with clips and sound, `assemble roughcut` to put the cut up for review, and `/akuko export` for an editable timeline.

**Host A (claude.ai).** The workspace has Node and usually ffmpeg, but the project lives in the board's database: read it (ArtifactData `get` of `akuko/project`), save it to a file, download each approved key frame into one folder named `<asset id>.<ext>` (or its file name), and run `../assemble/cli.ts preview --state <file> --media <folder> [--out <file>]`. Hand the MP4 to the person as a download. Do not store it with `storeAsset()` and do not add it to the project.

## `assemble rough` — free rough cut with sound

What it makes: every live shot in film order, each exactly the shot's `duration_s`, as one MP4 with sound. Code: `../assemble/rough.ts`, `../assemble/cli.ts`.

- **Picture**, per shot: the **approved** clip (`<shot>_clip`) when there is one. A clip longer than the shot plays from its start and is cut at the shot's end; a shorter one holds its last frame for the rest. Else the approved key frame, held, with the same gentle move as the preview. Else **black** for its length, with the reason. Same frame as the preview (1280 x 720 for 16:9), 24 fps unless `project.fps` or `--fps` says otherwise. Without `audio.master`, an approved lip-sync clip is not cut in; the plan says so (on the master clock it is: below).
- **Voice**: each approved voice-over take at its shot's start plus 0.1 s, normalised to -16 LUFS. A take that runs past its shot is kept whole, with a warning. With no approved take, the single `audio.narration` track from the start.
- **The project's own beds**: every **approved** `music` and `sfx` asset (the files the person supplied with `sound add-music` / `add-sfx`, licence recorded) is laid without any flag, where its `placement:` tag says:
  - `shot:<id>` (`--shot`): from that shot's start, trimmed to the shot;
  - `scene:<id>` (`--scene`): from the scene's first shot in the cut to the end of its last, trimmed to that span;
  - `film` (the default): from the start of the film to the end.
  Music is at -24 LUFS, ducked under the voice like `--music`, faded out over its last 2 s (half its length for a cue under 4 s); two music beds at the same time are both laid and the plan warns. Effects are at -24 LUFS like `--sfx`, with a short fade at the end. An asset that is **not approved** is never laid: the plan lists it as "not laid: <id> (<status>)". So is an approved one whose file is missing, that records no placement, or whose shot or scene is not in the cut; none of these stops the render. Room tone has no asset of its own (no field marks a music or sfx asset as room tone), so it comes only from `--room-tone`.
- **Flags** the person gives override the project's beds for this render (nothing is saved):
  - `--music <file> [--music-offset <s>]` **replaces all the project's music** (each is listed "not laid: <id> (approved; replaced by --music for this render)"): from the start of the film, starting `<s>` seconds into the file, at -24 LUFS, ducked under the voice (a compressor keyed from the voice bus), faded out over the last 2 s;
  - `--sfx <file>@<shot id>` (repeat it) **adds** to the project's effects: at that shot's start, trimmed to the shot, at -24 LUFS;
  - `--room-tone <file>`: low under everything (about -36 LUFS), looped to the film's length;
  - `--no-project-beds`: lay none of the project's music or effects (each is listed); the other flags still work.
- **Mix**: everything mixed, cut to the film's length, then a limiter. After the render the integrated loudness is measured and printed (the recipe came out near -16 LUFS).
- **A project with `audio.master`** (locked audio that sets the timing) is cut on that clock instead, **placed by the export's own plan** (`../handoff/plan.ts#buildPlan`), so every shot and card sits on the same frame as in the FCPXML (`../assemble/parity.test.ts` checks it frame by frame): each shot at its `film` time, an overlapping shot cut where the next starts, black where no shot is, as long as the master. Approved **cards** are cut in where the export places them (a still card held for its slot, a video card played); a card inside a shot splits it. An approved **lip-sync** clip is cut in over its recorded span, with the shot's key frame (and its move) held around it. A clip shorter than its slot holds its last frame where the export leaves a gap. The master is laid whole and untouched (no loudness change, no limiter when it is alone). Voice-over takes, the narration track and the project's music and effects are not laid, because the master covers them (the same rule as the export's master timeline; each bed is listed "not laid: <id> (approved; covered by the master audio, which is laid whole)"); beds given by flags can still go on top. A shot with no film time is left out and listed.

**It is a by-product, not stage output.** It is never a review unit: no unit, asset, decision or ledger entry is made, nothing in `akuko.json` changes, and no stage moves (`stages.assemble` stays as it is). Say that to the person in those words every time, along with which shots were black and why, which clips were cut or held, and what was left out.

Steps:

0. **Fold decisions first** (`../decisions/cli.ts fold`), as for the preview. Tell the person what the fold reported.
1. **Beds**: the project's approved music and effects go in by themselves. Ask whether they want anything else for this cut: other music instead (`--music`, which replaces the project's), room tone, extra effects and which shot each belongs to, or none of the project's beds (`--no-project-beds`). All optional.
2. **Dry run**: `node --experimental-strip-types ../assemble/cli.ts rough --project <folder> --dry-run [--music <file> --music-offset <s>] [--room-tone <file>] [--sfx <file>@<shot id> ...] [--no-project-beds]`. It prints one line per shot (length; clip with what was cut or held, key frame and move, or black and why), one line per sound (where it starts, its level; for a bed, where it came from: the project asset id and its file, or the flag, with its placement and trim), anything left out, every "not laid: <id> (<why>)", warnings, and the notice. An effect on a shot that does not exist, or a missing master, is a "cannot render" line (exit 2): fix it first. Show the person the plan before rendering.
3. **Render**: the same without `--dry-run` writes `<project>/cut/rough/rough-cut.mp4` (`--out <file>` to put it elsewhere). Without ffmpeg it writes nothing and says so; the plan is still the answer. The command passes the mix to ffmpeg as a file, `-/filter_complex` on FFmpeg 7 and later, `-filter_complex_script` on older builds, and tries the other if the first is refused.
4. **Hand it over** with the notice and the measured loudness. You cannot hear it: say the person must listen for levels, the ducking and anything that clashes. Offer `assemble roughcut` to put the project's cut up for review, and `/akuko export` for an editable timeline.

Optional, for the production report: after a render, `node --experimental-strip-types ../lib/metrics.ts record <folder> render --what roughcut --seconds <length>` (`preview` likewise); best effort, it never fails the render.

**Host A (claude.ai).** As for the preview: save the project to a file, download each approved clip, key frame, voice-over take, music and effect into one folder named `<asset id>.<ext>` (or its file name), and run `../assemble/cli.ts rough --state <file> --media <folder> [--out <file>]` with any bed flags. Hand the MP4 over as a download; do not store it with `storeAsset()` and do not add it to the project.

## `assemble roughcut` — the rough cut as a review unit

What it makes: the project's own cut, exactly as `assemble rough` makes it **without flags** (the project's approved music and effects, or the master; on the master clock, placed by the export), rendered to `<project>/cut/rough/roughcut-<cut>.mp4` and recorded as **one unit**, `roughcut` (kind `timeline`, stage `assemble`, tags `roughcut`, `cut:<cut>`), at **`pending-review`**. `<cut>` is a digest of everything that decides the picture and sound (each shot and card, its frames, its file and that file's hash, the move, each sound); a manifest beside the MP4 (`roughcut-<cut>.json`) lists them, so the next run can say what changed. Hosts B and C only (on claude.ai, use `assemble rough`). Code: `../assemble/rough.ts`, `../assemble/cli.ts`.

**akuko never approves it.** Only a person approves the rough cut or sends it back, the ordinary way: on the board, or in chat with their exact reply ("approve roughcut" / "send back roughcut", `../review/chat.ts decide`). The stage's gate stays the fold's: the stage shows `in-review` while the rough cut waits, once the stage is open (a rough cut made while an earlier stage is still open is like a part worked ahead: the stage stays `locked`).

Steps:

0. **Fold decisions first** (`../decisions/cli.ts fold`). Tell the person what the fold reported.
1. **Dry run**: `node --experimental-strip-types ../assemble/cli.ts roughcut --project <folder> --dry-run`. It prints the plan (as `rough` does), what would happen, and where picture lock stands. A "cannot render" line (exit 2) is fixed first.
2. **Render**: the same without `--dry-run`. It renders only when nobody is looking at a different cut:
   - no rough cut yet: renders it and records `roughcut` at `pending-review`;
   - the rough cut on file **is** this cut: nothing to render (if its file is missing, the same cut is rendered again and its status is kept);
   - the cut changed under a rough cut **waiting for review** or **approved**: **refused** (exit 1), with what changed, shot by shot. Never replace what the person may be watching, or approved: ask them, and record their send-back first;
   - the rough cut was **sent back** (`needs-rework`): renders the revised cut once what it waits on is approved again, records it at `pending-review` again with an agent comment "Revised: re-rendered after it was sent back. What changed: …; re-rendered N part(s) (…), M reused unchanged." The earlier render is kept. If nothing in the cut changed since the send-back, it is refused: change what the person asked for first. `--anyway` renders while a sent-back shot is still not approved again, only on the person's word.
   Each shot's picture is kept as a **part** (`<project>/cut/rough/parts/`, named by what is in it and the ffmpeg arguments that make it), so a re-render renders only the parts that changed (a sent-back shot's span), joins them and mixes the sound again. If the rough cut itself changed while it rendered (a person approved it or sent it back meanwhile), the render is kept on disk but nothing is recorded: run `roughcut` again.
3. **Hand it over** with the notice: it is waiting for the person; only they approve it or send it back.

## `assemble send-back` — one shot back from the rough cut

When the person, watching the rough cut, says what should change about one shot (or card), record it in their words:

`node --experimental-strip-types ../assemble/cli.ts send-back --project <folder> --shot <shot or card id> --text "<their words>" [--unit <id>] [--by <person>]`

It records two `request-changes` decisions (`chat@1`, folded like any other): one on the **picture unit the cut shows for that shot** (its clip, lip-sync clip or key frame, or the card), which goes back to **its own stage** (`needs-rework` in motion, key frames or export) with their words as the comment; and one on `roughcut` with "<shot>: <their words>". The rough cut is tagged `waiting:<unit>` and is re-rendered (step 2 above) once that unit is approved again; only its span is rendered anew. Refused: a shot that is black in the cut (nothing approved to send back: tell the person what is missing instead), an id that is not in the project, no words, and a shot the cut shows two units for (a lip-sync with its key frame around it): ask which, then pass `--unit`. To send back the whole cut (pacing, music), record their words on `roughcut` itself (`../review/chat.ts decide --unit roughcut --action send-back --text "…"`).

## `assemble lock` — picture lock

Picture lock is recorded **only on the person's own exact words**, the same way as a sign-off (`../decisions/cli.ts signoff`): never inferred from "looks good", "approved" or "ship it".

1. `node --experimental-strip-types ../assemble/cli.ts lock --project <folder>` says where the rough cut and the lock stand, and, when the rough cut is approved and shows the cut as it is now, the exact reply to ask for.
2. Ask the person. Only their reply **"lock picture"** counts (case, and a final full stop or exclamation mark, do not matter).
3. `... lock --project <folder> --said "<their reply>" [--by <person>] [--via "<how they said it>"]` records one `note` decision on `roughcut`: "lock picture · cut <cut>[ · via <how>]". Refused (exit 1, nothing written): any other words, an agent name, someone not in the project's `people` (when it lists any), a rough cut that is not approved or no longer shows the cut, and a picture already locked.

Picture is **locked** while the lock's cut is the cut on file and the rough cut is approved. When an approved shot changes (sent back, replaced, moved, a card or sound changed), the lock is no longer in force at once, and the next `roughcut` or `lock` run writes "Picture lock cleared (lock <decision id>): … Changed: …" on `roughcut`; the id ties the clear to that lock, so it never comes back in force. `lock` and `send-back` take no `--fps`: they work on the project's own cut; and while a lock is recorded, `roughcut` takes no `--fps` other than `project.fps` (none at all when it is unset). A lock is cleared only when every file the cut is made of can be read: with one missing or unreadable (a drive unplugged, the master moved), `lock` and `roughcut` say "Picture lock status cannot be checked: …", clear nothing and record nothing, and the lock is as it was once the file is back. Every lock that is not in force is cleared in the same pass, an older hand-written one too. "The cut" includes each file's stamp on disk (its size and a hash of its start, middle and end), so a clip, key frame or master replaced or edited outside akuko changes it too. Picture can be locked again once the new rough cut is approved. The lock is recorded on the person's word: attested, not proven. It does not change any status, and the export does not read it.

## Rules it inherits

- Detect the host first; read the project only through the host adapter (`../hosts/`). The preview and `assemble rough` write no project state; `roughcut`, `send-back` and `lock` write only the `roughcut` unit and decisions.
- Fold decisions before doing anything else (`../lib/state.md` §Decision folding).
- Free: no provider call, no spend gate. It never approves anything and never auto-advances: the rough cut ends at a person's review like every other stage, and picture lock is their exact words.
