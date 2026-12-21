import type { SpeechRequest, SpeechResult } from "./flite";

type Playback = { id: number; pitch: number; volume: number };

/** Use the game's unlocked Web Audio graph on devices without working Web Speech. */
export class LocalSpeech {
  private worker?: Worker;
  private output?: { context: AudioContext; master: GainNode };
  private source?: AudioBufferSourceNode;
  private pending?: Playback;
  private sequence = 0;

  get supported(): boolean {
    return typeof Worker !== "undefined" && typeof WebAssembly !== "undefined" && typeof AudioContext !== "undefined";
  }

  connect(context: AudioContext, master: GainNode): void {
    this.output = { context, master };
  }

  speak(text: string, voice: SpeechRequest["voice"], pitch: number, rate: number, volume: number): void {
    if (!this.output || !this.supported) return;
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL("./flite.worker.ts", import.meta.url), { type: "module" });
        this.worker.onmessage = ({ data }: MessageEvent<SpeechResult>) => void this.play(data);
        this.worker.onerror = () => this.resetWorker();
      }
      const id = ++this.sequence;
      this.pending = { id, pitch, volume };
      // Compensate for the speed change from pitching the rendered audio.
      this.worker.postMessage({ id, voice, text, stretch: pitch / rate } satisfies SpeechRequest);
    } catch (error) {
      this.resetWorker();
      console.warn("Could not start local speech", error);
    }
  }

  private async play({ id, wav }: SpeechResult): Promise<void> {
    const turn = this.pending;
    if (!turn || turn.id !== id || !this.output) return;
    if (!wav) return this.resetWorker();
    const { context, master } = this.output;
    try {
      const buffer = await context.decodeAudioData(wav);
      if (this.pending !== turn) return;
      this.pending = undefined;
      const source = this.source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.playbackRate.value = turn.pitch;
      gain.gain.value = turn.volume;
      source.connect(gain);
      gain.connect(master);
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        if (this.source === source) this.source = undefined;
      };
      source.start();
    } catch (error) {
      console.warn("Could not play local speech", error);
    }
  }

  stop(): void {
    if (this.pending) this.worker?.postMessage(null);
    this.pending = undefined;
    this.source?.stop();
    this.source = undefined;
  }

  private resetWorker(): void {
    this.pending = undefined;
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose(): void {
    this.stop();
    this.resetWorker();
    this.output = undefined;
  }
}
