/**
 * akuko — shot treatments (WP-27): what each shot gets, defined once.
 *
 * A shot's `treatment` decides its motion. Paid treatments are opt-in: a shot
 * with no `treatment` gets the default for its tier, and only a person makes a
 * shot `video` or `lipsync` (the `treat` command, on their words).
 *
 *   tier A  → still-move   (a hero candidate: flagged, never made paid by default)
 *   tier B  → still-move
 *   tier C  → still
 *   no tier → undefined    (today's behaviour: every shot gets a `<shot>_clip`) for a HAND-MADE project;
 *             but a shot imported from a sheet (`source.kind === 'sheet'`) with a missing or unreadable tier
 *             is `still`: never a paid clip by accident. Only an explicit `treatment` makes it video.
 *
 * `setup/estimate.ts` (WP-30) imports `treatmentOf` from here (WP-32); its test still pins the table.
 */

import type { AkukoProject, BibleEntry, Shot, ShotTier, ShotTreatment } from '../schema/akuko-project.ts';

/** The default treatment per tier. A shot with no tier has no default (see `treatmentOf`). */
export const DEFAULT_TREATMENT: Readonly<Record<ShotTier, ShotTreatment>> = {
  A: 'still-move',
  B: 'still-move',
  C: 'still',
};

/**
 * What every treatment helper reads from a shot: its own treatment, its tier, and whether it came from a sheet.
 * One shape for all of them (WP-32), so a caller can never pass a shot without `source` to one helper and with it
 * to another and get two answers.
 */
export type TreatmentInput = Partial<Pick<Shot, 'id'>> & Pick<Shot, 'treatment' | 'tier' | 'intent'> & { source?: { kind?: string } | undefined };

/**
 * Treatments rendered on this machine with HyperFrames, at no provider spend. They are not values of
 * `shot.treatment` (that enum is the project schema's): a shot is one of them by its kind, kept in `intent`
 * (`profiles/music-video/breakdown.md`), unless a person has set a `treatment` of their own.
 *
 *   lyric-card   the lyric lines typeset over the approved key frame, with its move, timed to the lines
 *   visualizer   the approved key frame looping, pulsing on the beat grid
 */
export const LOCAL_TREATMENTS = ['lyric-card', 'visualizer'] as const;
export type LocalTreatment = (typeof LOCAL_TREATMENTS)[number];

/**
 * A music-video shot id (`s<N>_b<M>`, `breakdown/song.ts`). Local treatments belong to the music-video profile, and a
 * shot carries no profile of its own, so its id is what says so: a film's `intent` of "visualizer" is just words.
 */
export const SONG_SHOT = /^s\d+_b\d+[A-Z]?$/;

/** The local treatment a shot gets, if any. An explicit `treatment` (a person's word) always wins, so `treat --as still` opts out. */
export function localTreatmentOf(shot: Pick<TreatmentInput, 'id' | 'treatment' | 'intent'>): LocalTreatment | undefined {
  if (shot.treatment !== undefined) return undefined;
  if (shot.id !== undefined && !SONG_SHOT.test(shot.id)) return undefined;
  return (LOCAL_TREATMENTS as readonly string[]).includes(shot.intent ?? '') ? (shot.intent as LocalTreatment) : undefined;
}

/** A bible entry that holds the lyric cards' type style, not a look: no images, and never part of a key frame's prompt. */
export const TYPOGRAPHY_ROLE = 'typography';
export const TYPOGRAPHY_ID = 'type-style';
/** Both the id and the role: a film's own style entry that happens to say "typography" is a look like any other. */
export const isTypography = (e: Pick<BibleEntry, 'id' | 'role'>): boolean => e.id === TYPOGRAPHY_ID && (e.role ?? '').trim().toLowerCase() === TYPOGRAPHY_ROLE;

/** The treatment a shot gets: its own, else its tier's default, else `undefined` (legacy: a clip per shot). A local treatment is `still`: nothing paid. */
export function treatmentOf(shot: TreatmentInput): ShotTreatment | undefined {
  if (shot.treatment !== undefined) return shot.treatment;
  if (localTreatmentOf(shot) !== undefined) return 'still';
  const byTier = shot.tier === undefined ? undefined : (DEFAULT_TREATMENT as Partial<Record<string, ShotTreatment>>)[shot.tier];
  if (byTier !== undefined) return byTier;
  return shot.source?.kind === 'sheet' ? 'still' : undefined;
}

/** An imported (sheet) shot with no usable tier and no treatment: treated as `still`, so the person should hear about it. */
export function isUntieredImport(shot: TreatmentInput): boolean {
  return shot.source?.kind === 'sheet' && shot.treatment === undefined && (shot.tier === undefined || !(shot.tier in DEFAULT_TREATMENT));
}

/** One line per shot that is a hero or lip-sync candidate and has not been chosen yet. Flags only: the person decides. */
export function candidateFlags(p: AkukoProject, live: (s: Shot) => boolean = () => true): string[] {
  const out: string[] = [];
  for (const s of p.shots) {
    if (!live(s)) continue;
    const t = treatmentOf(s);
    const lip = isLipsyncCandidate(s, p) && t !== 'lipsync';
    const hero = isHeroCandidate(s) && t !== 'video' && t !== 'lipsync';
    if (!lip && !hero) continue;
    out.push(`${s.id}: tier A${lip ? ', spoken line, a lip-sync candidate' : ', a hero candidate'}; the person decides`);
  }
  return out;
}

/** Does this shot get a paid `<shot>_clip` unit: an explicit `video`, or no tier and no treatment (today's behaviour). */
export function wantsClip(shot: TreatmentInput): boolean {
  const t = treatmentOf(shot);
  return t === undefined || t === 'video';
}

/** Does this shot get a free camera move on its still. */
export function wantsMove(shot: TreatmentInput): boolean {
  return treatmentOf(shot) === 'still-move';
}

/** A tier-A shot: a candidate for a generated clip. Only flagged; the person decides. */
export function isHeroCandidate(shot: Pick<Shot, 'tier'>): boolean {
  return shot.tier === 'A';
}

/** A tier-A shot with a spoken line: a candidate for lip-sync. Only flagged; the person decides. Thought lines need nothing. */
export function isLipsyncCandidate(shot: Pick<Shot, 'tier' | 'lines'>, _project?: AkukoProject): boolean {
  return shot.tier === 'A' && (shot.lines ?? []).some((l) => l.kind === 'spoken');
}
