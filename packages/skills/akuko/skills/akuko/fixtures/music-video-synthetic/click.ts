/**
 * A synthetic song for the music-video profile: a click track, nothing else.
 * 90 bpm in 4/4 (a bar is 2.667 s, so four bars are longer than a 10 s clip),
 * a 0.4 s pickup before the first bar, 28 bars, then a short tail: 76 s.
 * The first beat of each bar is a higher, louder click.
 *
 * The lyrics (`lyrics.lrc`), the song map (`song-map.txt`), a hand-written beat
 * grid (`beat-grid.manual.json`) and a breakdown proposal (`proposal.json`) sit
 * beside this file. Everything is made up.
 *
 *   node --experimental-strip-types fixtures/music-video-synthetic/click.ts <out.wav>
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SONG = { bpm: 90, meter: 4, firstBarS: 0.4, bars: 28, seconds: 76 } as const;

/** A mono 16-bit PCM WAV of the click track. */
export function clickTrackWav(o: { sampleRate?: number } = {}): Uint8Array {
  const sr = o.sampleRate ?? 22050;
  const n = Math.round(SONG.seconds * sr);
  const beat = 60 / SONG.bpm;
  const pcm = new Int16Array(n);
  const clicks = SONG.bars * SONG.meter;
  for (let k = 0; k < clicks; k++) {
    const start = Math.round((SONG.firstBarS + k * beat) * sr);
    const down = k % SONG.meter === 0;
    const freq = down ? 1600 : 1000;
    const amp = down ? 30000 : 18000;
    for (let i = 0; i < Math.round(0.05 * sr) && start + i < n; i++) {
      pcm[start + i] = Math.round(amp * Math.exp(-i / (sr * 0.01)) * Math.sin((2 * Math.PI * freq * i) / sr));
    }
  }
  const data = new Uint8Array(pcm.buffer);
  const head = new DataView(new ArrayBuffer(44));
  const tag = (at: number, s: string) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); head.setUint32(4, 36 + data.length, true); tag(8, 'WAVE');
  tag(12, 'fmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, sr, true); head.setUint32(28, sr * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true);
  tag(36, 'data'); head.setUint32(40, data.length, true);
  const out = new Uint8Array(44 + data.length);
  out.set(new Uint8Array(head.buffer), 0);
  out.set(data, 44);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = process.argv[2];
  if (!file) { console.error('usage: click.ts <out.wav>'); process.exit(2); }
  writeFileSync(file, clickTrackWav());
  console.log(`wrote ${file} (${SONG.seconds} s, ${SONG.bpm} bpm, ${SONG.bars} bars)`);
}
