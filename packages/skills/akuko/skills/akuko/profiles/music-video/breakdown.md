# Music-video profile — intake and breakdown rules

Read by `actions/intake.md` and `actions/breakdown.md` when `project.profile` is `music-video`. The song is the spine: **sections are scenes, bars are shots, lyric lines are timed units, and the master audio is the clock.** Every later stage (sketch, bible, key frames, motion, sound, assemble, export) is the film's, unchanged. The mechanics are code: `../../audio/beat-grid.ts` (the grid, the song map, the lyrics) and `../../breakdown/song.ts` (the cut).

## What intake takes

| Input | Form | Becomes |
|---|---|---|
| The song | a WAV, the finished mix | `audio.master`: the clock. Every time below is seconds on it, 0 = its first sample |
| The lyrics | LRC (`[mm:ss.xx]words`) or plain text with a time first (`0:11.07 words`) | `audio.lines[]`, ids `lyric-001`…, kind `spoken`, `text`, `film_in_s` / `film_out_s` |
| The song map (optional) | one section a line: `0:11.07 verse` | the grid's `sections` (default: one section, `song`) |
| The beat grid | found by `studio-beat-detect` (librosa), or by hand: `--bpm <n> [--first-bar <s>] [--meter 4]`, or a `--grid <json>` | `audio/beat-grid.json`, beside `akuko.json` |
| A treatment or mood note (optional) | prose | read by you for the breakdown; not stored |

A lyric line ends where the next one starts, at an empty stamp (`[00:31.00]` with no words), or at the end of its section, whichever is first. Intake records two units for review, the lyrics (`script-source`) and the beat grid (`audio-beat-grid`); **breakdown opens when a person approves both.** Check the grid against the song before asking: are the bars where the music's bars are, and do the sections start where the person hears them? If librosa found the beat but not the bar (the bars are a beat or two late), write the grid by hand with `--first-bar`.

**Grid shape** (`BeatGrid`, `audio/beat-grid.ts`): `bpm`; `downbeats_s` (bar starts, ascending); `beats_s` (optional); `sections[] {label, start_s, end_s}` in order, not overlapping; `source` `studio-beat-detect` or `manual`. It is read and written only through `readBeatGrid()` / `writeBeatGrid()`.

## The structure

- **Scene** = one section of the song, in song order: id `s<N>`, heading = its label (`intro`, `verse`, `chorus`, `bridge`, `outro`, or the person's own). A section start is moved to the nearest bar start.
- **Shot** = 1, 2 or 4 bars (`bars_per_shot`, per section; default 2), starting on a bar. Id `s<N>_b<M>`: section N, starting at bar M (bar 0 is a pickup before the first bar; a pickup joins the first bar, and a short tail after the last bar joins it).
- **Clip limit**: no shot is longer than `defaults.shot_seconds.max` in `profile.json` (10 s, the model clip limit). A group of bars that is too long is halved (4 bars at 90 bpm, 10.7 s, become 2 + 2); a single bar that is too long (a very slow song) is cut on its beats (`s3_b9`, `s3_b9A`). There is no 5 s floor: one bar at a fast tempo is a short shot, on purpose.
- **Lyric lines** belong to the shot they start in (`shot.lines[]`); the shot's `script_line` is their words.
- **Shot kind** (kept in `intent`): `performance` (the artist sings the line in frame: a lip-sync candidate), `narrative`, `texture` (mood and detail between the lines) or `lyric-card` (the words on screen). Default: `performance` when a lyric line starts in the shot, else `texture`.

## Where to cut

- Count bars, not lines. A verse is usually 2 bars a shot; a chorus that should feel faster, 1; an intro, bridge or outro that breathes, 4.
- Change the kind at a section change, not in the middle of a phrase.
- Two principals at most in frame, as for a film (faces drift beyond that).
- Don't invent the artist's look or a story the person did not ask for. A mood note or treatment is the source of the narrative shots; without one, keep to performance and texture and ask.

## The proposal

The cuts are code; your judgement is the **look of each section and shot**, as JSON (any path outside the project folder). Every field is optional; `{}` cuts the song with the defaults.

```json
{
  "sections": [{ "n": 2, "bars_per_shot": 2, "summary": "…", "kind": "performance",
                 "shot_type": "ms", "camera_move": "static", "action": "…", "characters": ["Singer"], "location": "Rooftop" }],
  "shots":    [{ "id": "s2_b5", "shot_type": "cu", "camera_move": "push-in", "action": "…", "notes": "…", "prompt": "…" }],
  "checklist": { "characters": [{ "name": "Singer", "role": "Principal", "description": "…" }],
                 "locations":  [{ "name": "Rooftop", "description": "…" }],
                 "styles":     [{ "name": "Dusk Neon", "description": "…" }] }
}
```

A section's fields are the default for its shots; a shot's own fields win. Shot ids come from `plan` (run it first, with the proposal's `bars_per_shot`, and use the ids it prints). Unknown ids, names and fields are refused. Example: `../../fixtures/music-video-synthetic/proposal.json`.

## Lyric videos and visualizers

Two shot kinds are rendered on this machine with HyperFrames, at no provider spend (`actions/motion.md` §Lyric videos and visualizers):

- `lyric-card`: the lyric lines that overlap the shot, typeset over its approved key frame (with its move), each card on screen from its line's in time to its out time.
- `visualizer`: its key frame pulsing on the beat grid and swaying once, as a loop (its last frame is its first).

Set the kind in the proposal (`"kind": "lyric-card"` on a section or a shot). A whole lyric video is every section set to `lyric-card`; a visualizer is one or more sections set to `visualizer`. The key frames still go through the bible and key-frame stages and the person's review; the clips are made by `motion/cli.ts local` and reviewed like any clip.

### Typography (bible entry)

The lyric cards' type style is a bible **style** entry with role `typography` and id `type-style`. It is not a locked design: it is added at `pending-review` with a starting style, the person edits its notes and approves it on the board, **Final lyric renders wait for that approval** (drafts do not), the vendored fonts cover Latin, Latin Extended and Vietnamese (a line in another script is warned about), and a later change makes the cards stale (an approved clip is left alone and reported). It makes no image and is never part of a key frame's prompt.

```
font: Inter            # Inter | Newsreader | JetBrains Mono (the vendored fonts)
weight: 700            # snapped to a weight that family ships
size: 72               # px on a 1920 x 1080 frame, 24 to 200
color: #f5efe6         # #rrggbb
case: none             # none | upper | lower
align: center          # left | center | right
position: lower        # lower | center | upper (inside the 80% title-safe box)
shadow: yes            # yes | no
fade: 0.12             # s to arrive and to leave, 0 to 1
```

Any other note on the entry is the person's and is kept as written. A note that cannot be read is named and the default is used for it.

## Deliveries

A **16:9 master** (the rough cut and the Resolve handoff, on the master audio) and a **9:16 reframe**, planned only: a full-height 9:16 crop is the middle 32% of the 16:9 frame's width. Ask for key frames that keep the subject there, and say so on the sketch board; no 9:16 render is made yet.

## The artist (bible)

For `actions/bible.md`: the artist is a bible **character** with role `Principal`, so the images and their prompts are the film's: `../film/templates/character.md` (portrait, then turnaround). Locations and the look use `../film/templates/location.md` and `style.md` unchanged. This section adds only what differs when the principal is a real performer.

### Likeness and consent

- A real person's face is never generated from a name. The portrait comes from **reference photos the person supplies**, uploaded only when the house rules allow that exact file (`rules.uploads.allow[]`, matched by content hash, with `for: [<artist entry id>]`) and name a consent (`consent_ref` → `rules.consent[] {id, who, what, date}`). Without both, the reference is refused before any spend (`../../lib/state.md` §Rules guard).
- Record what the consent covers in the entry's `notes` ("likeness for this video's key frames and clips; no lip-sync" if that is the agreement). Lip-sync of a real performer is a separate yes.
- If there is no consent yet, keep the artist out of frame (`texture` and `narrative` shots, back or silhouette) and say so on the board.

### What the artist entry holds

- `description`: wardrobe, hair and any look the person asked for, in their words. Invent nothing about the person.
- `notes`: the consent line above; the performance style the person described (still and intense, loose and moving); anything that must never appear (a logo, a brand).

### Performance shots

A `performance` shot is a lip-sync candidate: a lyric line starts in it (`shot.lines[]`). It still follows the film's rules for faces: at most two principals in frame, and the artist's approved portrait attached to every key frame they appear in.
