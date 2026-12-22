import type { Request, Result } from "./voicePreview";

type Turn = Omit<Request, "id">;
type Pending = { id: number; key: string; audio: AudioBuffer[]; volume: number; fallback: () => void };

export class KokoroSpeech {
  private worker?: Worker;
  private output?: { context: AudioContext; gain: GainNode };
  private sequence = 0;
  private pending?: Pending;
  private timer?: ReturnType<typeof setTimeout>;
  private sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private cache = new Map<string, AudioBuffer[]>();
  private ready = false;
  status = "";
  onChange?: () => void;

  connect(context: AudioContext, master: GainNode): void {
    const gain = context.createGain();
    gain.connect(master);
    this.output = {context, gain};
  }

  private update(status: string): void {
    if (status === this.status) return;
    this.status = status;
    this.onChange?.();
  }

  private getWorker(): Worker {
    if (!this.worker) {
      const worker = this.worker = new Worker(new URL("./kokoro.worker.ts",import.meta.url),{type:"module"});
      worker.onmessage = ({data}: MessageEvent<Result>) => this.receive(data);
      worker.onerror = event => { if (this.worker === worker) this.fail(event.message); };
    }
    return this.worker;
  }

  prepare(turn: Turn): void {
    if (this.worker || !this.output) return;
    try {
      // Request zero precomputes the first sentence without scheduling any playback.
      this.getWorker().postMessage({...turn,id:0} satisfies Request);
    } catch (error) { this.fail(error); }
  }

  speak(turn: Turn, volume: number, fallback: () => void): void {
    if (!this.output) return fallback();
    const key = JSON.stringify(turn);
    const id = ++this.sequence;
    this.pending = {id,key,audio:[],volume,fallback};
    try {
      const cached = this.cache.get(key);
      if (cached) {
        for (const buffer of cached) this.play(buffer, volume);
        this.pending = undefined;
        return;
      }
      const worker = this.getWorker();
      this.update(this.ready ? "Preparing…" : "Loading…");
      worker.postMessage({...turn,id} satisfies Request);
      this.watch(id, this.ready ? 60000 : 120000);
    } catch (error) { this.fail(error); }
  }

  private watch(id: number, ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.pending?.id === id) this.fail("Speech timed out");
    }, ms);
  }

  private receive(result: Result): void {
    const turn = this.pending;
    if (!turn || turn.id !== result.id || !this.output) return;
    if ("error" in result) return this.fail(result.error);
    try {
      const buffer = this.output.context.createBuffer(1,result.samples.length,24000);
      buffer.getChannelData(0).set(result.samples);
      turn.audio.push(buffer);
      this.play(buffer,turn.volume);
      this.ready = true;
      this.update("");
      if (result.last) {
        clearTimeout(this.timer);
        this.pending = undefined;
        // Bound the cache for standalone headsets. Retain the most recent turns for A/B replay.
        if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(turn.key,turn.audio);
      } else this.watch(turn.id,60000);
    } catch (error) { this.fail(error); }
  }

  private play(buffer: AudioBuffer, volume: number): void {
    const {context,gain} = this.output!;
    const source = context.createBufferSource();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain);
    this.sources.add(source);
    source.onended = () => { source.disconnect(); this.sources.delete(source); };
    const start = Math.max(context.currentTime,this.nextStart);
    source.start(start);
    this.nextStart = start + buffer.duration;
  }

  private fail(error: unknown): void {
    console.warn("Kokoro playback failed",error);
    const fallback = this.pending?.fallback;
    this.stop();
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
    fallback?.();
  }

  stop(): void {
    clearTimeout(this.timer);
    if (this.pending) this.worker?.postMessage(null);
    this.pending = undefined;
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.nextStart = 0;
    this.update("");
  }

  dispose(): void {
    this.stop();
    this.worker?.terminate();
    this.worker = undefined;
    this.cache.clear();
    this.output?.gain.disconnect();
    this.output = undefined;
  }
}
