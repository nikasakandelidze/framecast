// Procedural background music: a soft, warm ambient bed (pads + bass + gentle arpeggio + reverb).
// Generated locally so there is nothing to download and no licensing to worry about.
import fs from "node:fs";

const SR = 44100;

// C major-ish progression, 2 bars each at 72 BPM: Cmaj9 – Am7 – Fmaj7 – G6sus
const CHORDS: number[][] = [
  [48, 55, 59, 62, 64],
  [45, 52, 55, 60, 64],
  [41, 48, 52, 57, 60],
  [43, 50, 55, 57, 62],
];
const BPM = 72;
const BEAT = 60 / BPM;
const CHORD_LEN = BEAT * 8;

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

function writeWav(file: string, L: Float32Array, R: Float32Array) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4);
  }
  // Written aside and renamed into place: the file is cached by name, so a crash mid-write must not leave
  // a truncated WAV that every later export would reuse.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Render `seconds` of music to a 16-bit stereo WAV, normalized to about -20 dBFS RMS. */
export function generateMusic(file: string, seconds: number) {
  const n = Math.ceil(seconds * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const add = (i: number, l: number, r: number) => {
    if (i >= 0 && i < n) {
      L[i] += l;
      R[i] += r;
    }
  };

  const chordCount = Math.ceil(seconds / CHORD_LEN) + 1;
  for (let c = 0; c < chordCount; c++) {
    const notes = CHORDS[c % CHORDS.length];
    const t0 = c * CHORD_LEN;
    const len = CHORD_LEN + 1.6; // overlap so chords melt into each other
    const i0 = Math.floor(t0 * SR);
    const ilen = Math.floor(len * SR);
    // pad: each note = a few detuned sines with soft attack/release and a slow swell
    for (const [k, note] of notes.entries()) {
      const f = midi(note + 12);
      const pan = 0.5 + (k / (notes.length - 1) - 0.5) * 0.6;
      for (let j = 0; j < ilen; j++) {
        const t = j / SR;
        const env = Math.min(1, t / 1.4) * Math.min(1, (len - t) / 1.6) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 0.11 * t + k));
        const s =
          Math.sin(2 * Math.PI * f * t) * 0.6 +
          Math.sin(2 * Math.PI * f * 1.003 * t + 1.1) * 0.3 +
          Math.sin(2 * Math.PI * f * 2.001 * t + 0.4) * 0.08;
        const v = s * env * 0.05;
        add(i0 + j, v * (1 - pan) * 1.4, v * pan * 1.4);
      }
    }
    // soft bass on the root
    const fb = midi(notes[0] - 12 + 12);
    for (let j = 0; j < ilen; j++) {
      const t = j / SR;
      const env = Math.min(1, t / 0.3) * Math.min(1, (len - t) / 1.2);
      const v = (Math.sin(2 * Math.PI * fb * t) + 0.15 * Math.sin(4 * Math.PI * fb * t)) * env * 0.07;
      add(i0 + j, v, v);
    }
    // gentle arpeggio: eighth notes, up the chord, plucked sine with a short decay
    const arp = [notes[1], notes[2], notes[3], notes[4], notes[3], notes[2]].map((x) => x + 24);
    for (let b = 0; b < 16; b++) {
      if (b % 8 === 7) continue; // breathe
      const f = midi(arp[b % arp.length]);
      const s0 = Math.floor((t0 + (b * BEAT) / 2) * SR);
      const plen = Math.floor(1.2 * SR);
      const pan = b % 2 ? 0.35 : 0.65;
      for (let j = 0; j < plen; j++) {
        const t = j / SR;
        const env = Math.min(1, t / 0.006) * Math.exp(-t * 4.2);
        const v = (Math.sin(2 * Math.PI * f * t) + 0.2 * Math.sin(2 * Math.PI * f * 3 * t) * Math.exp(-t * 9)) * env * 0.035;
        add(s0 + j, v * (1 - pan) * 1.4, v * pan * 1.4);
      }
    }
  }

  // simple stereo reverb: a few feedback combs per side
  const combs = (x: Float32Array, delays: number[]) => {
    const out = new Float32Array(n);
    for (const d of delays) {
      const D = Math.floor(d * SR);
      const buf = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const y = x[i] + (i >= D ? buf[i - D] * 0.78 : 0);
        buf[i] = y;
        out[i] += y * 0.12;
      }
    }
    return out;
  };
  const rl = combs(L, [0.0297, 0.0371, 0.0411, 0.0437]);
  const rr = combs(R, [0.0311, 0.0353, 0.0423, 0.0451]);
  for (let i = 0; i < n; i++) {
    L[i] = L[i] * 0.75 + rl[i] * 0.35;
    R[i] = R[i] * 0.75 + rr[i] * 0.35;
  }

  // normalize to ~ -20 dBFS RMS with a soft clip for safety
  let sum = 0;
  for (let i = 0; i < n; i++) sum += L[i] * L[i] + R[i] * R[i];
  const rms = Math.sqrt(sum / (2 * n)) || 1;
  const g = 0.1 / rms;
  for (let i = 0; i < n; i++) {
    L[i] = Math.tanh(L[i] * g);
    R[i] = Math.tanh(R[i] * g);
  }
  writeWav(file, L, R);
}
