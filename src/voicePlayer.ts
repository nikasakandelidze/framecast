import { voiceFileTime, voicesAt, type VoiceClip } from "../shared/types";

/**
 * Plays voice clips through Web Audio, following the video's clock. Audio elements take 100-200 ms to
 * start, which is enough to see on lips; a decoded buffer starts on the next audio block. Used by both the
 * editor preview and the exporter so they place clips identically.
 */
export class VoicePlayer {
  private buffers = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<void>>();
  private playing = new Map<string, { src: AudioBufferSourceNode; gain: GainNode; startedAt: number; from: number }>();

  constructor(
    private ctx: AudioContext,
    private out: AudioNode,
    private base: string,
  ) {}

  /** Fetch and decode the clips' files (once each). */
  load(voices: VoiceClip[]): Promise<void> {
    return Promise.all(
      voices.map((v) => {
        if (!this.loading.has(v.file)) {
          this.loading.set(
            v.file,
            fetch(`${this.base}/${v.file}`)
              .then((r) => {
                if (!r.ok) throw new Error(`Could not load voice clip ${v.file}`);
                return r.arrayBuffer();
              })
              .then((b) => this.ctx.decodeAudioData(b))
              .then((buf) => void this.buffers.set(v.file, buf)),
          );
        }
        return this.loading.get(v.file)!;
      }),
    ).then(() => {});
  }

  /** Make the clips under source time `t` play from the right place, and stop the rest. */
  sync(voices: VoiceClip[], t: number) {
    const active = new Map(voicesAt({ voices }, t).clips.map((v) => [v.id, v]));
    for (const id of [...this.playing.keys()]) if (!active.has(id)) this.stop(id);
    for (const v of active.values()) {
      const buf = this.buffers.get(v.file);
      if (!buf) continue; // still loading
      const want = voiceFileTime(v, t);
      const p = this.playing.get(v.id);
      if (p) {
        // Restart only when the video jumped (seek, cut, stall); small clock jitter is left alone.
        const pos = p.from + (this.ctx.currentTime - p.startedAt);
        if (Math.abs(pos - want) < 0.06) {
          p.gain.gain.value = v.gain;
          continue;
        }
        this.stop(v.id);
      }
      if (want >= buf.duration) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const gain = this.ctx.createGain();
      gain.gain.value = v.gain;
      src.connect(gain).connect(this.out);
      src.start(0, want, Math.max(0, v.end - t));
      this.playing.set(v.id, { src, gain, startedAt: this.ctx.currentTime, from: want });
    }
  }

  stopAll() {
    for (const id of [...this.playing.keys()]) this.stop(id);
  }

  private stop(id: string) {
    const p = this.playing.get(id);
    if (!p) return;
    this.playing.delete(id);
    try {
      p.src.stop();
    } catch {
      /* already ended */
    }
    p.src.disconnect();
    p.gain.disconnect();
  }
}
