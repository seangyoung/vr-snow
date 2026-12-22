import type { Request, Result, Turn } from "./voicePreview";

type Clip = { turn: Turn; audio: AudioBuffer[]; complete: boolean };
type Playback = { clip: Clip; volume: number; fallback: () => void; scheduled: number };
const keyOf = ({voice,rate,text}: Turn) => JSON.stringify([voice,rate,text]);

/** One inference at a time. Prepared clips are silent until selected for playback. */
export class KokoroSpeech {
  private worker?: Worker;
  private output?: { context: AudioContext; gain: GainNode };
  private sequence = 0;
  private job?: { id: number; clip: Clip };
  private active?: Playback;
  private replies: Clip[] = [];
  private opening?: Clip;
  private timer?: ReturnType<typeof setTimeout>;
  private sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private cache = new Map<string, Clip>();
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

  private clip(turn: Turn): Clip {
    const key = keyOf(turn);
    const clip = this.cache.get(key) ?? {turn,audio:[],complete:false};
    this.cache.delete(key);
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key,clip);
    return clip;
  }

  prepare(turn: Turn, replies: Turn[] = []): void {
    if (this.job || this.active || !this.output) return;
    // Use time in the office for the whole introduction before its branches.
    this.opening = this.clip(turn);
    this.replies = replies.map(reply => this.clip(reply));
    this.pump();
  }

  speak(turn: Turn, volume: number, fallback: () => void, replies: Turn[] = []): void {
    if (!this.output) return fallback();
    this.stopPlayback();
    const clip = this.clip(turn);
    this.active = {clip,volume,fallback,scheduled:0};
    this.replies = [...new Set(replies.map(reply => this.clip(reply)))].filter(item => item !== clip);
    // Promote an in-flight match. Discard other branches before requesting more audio.
    // A cached opening may already have started preparing one of its options.
    if (this.job && this.job.clip !== clip && !(clip.complete && this.replies.includes(this.job.clip))) {
      this.cancelJob();
    }
    this.pump();
  }

  private pump(): void {
    try {
      const playing = this.active;
      if (playing) {
        // Only this path schedules audio. Even a partial hit can start immediately
        // while the worker is still finishing a different sentence.
        const {audio,complete} = playing.clip;
        while (playing.scheduled < audio.length) this.play(audio[playing.scheduled++],playing.volume);
        this.update(audio.length ? "" : this.ready ? "Preparing…" : "Loading…");
        if (complete) this.active = undefined;
      }
      if (this.job) return;

      // Finish current speech first. Then request one sentence per answer, in
      // choice order, before starting any answer's second sentence.
      let next = this.active?.clip ?? (this.opening?.complete ? undefined : this.opening);
      if (!next) {
        for (const reply of this.replies) {
          if (!reply.complete && (!next || reply.audio.length < next.audio.length)) next=reply;
        }
      }
      if (!next) return;
      const id = ++this.sequence;
      this.job = {id,clip:next};
      this.getWorker().postMessage({...next.turn,id,index:next.audio.length} satisfies Request);
      this.timer = setTimeout(() => {
        if (this.job?.id === id) this.fail("Speech timed out");
      },this.ready ? 60000 : 120000);
    } catch (error) { this.fail(error); }
  }

  private receive(result: Result): void {
    if (result.id !== this.job?.id || !this.output) return;
    clearTimeout(this.timer);
    const {clip} = this.job;
    this.job = undefined;
    if ("error" in result) {
      if (this.active) return this.fail(result.error);
      // A speculative failure must never switch the player to Flite.
      if (clip === this.opening) this.opening = undefined;
      this.replies = this.replies.filter(item => item !== clip);
      this.pump();
      return;
    }
    try {
      const buffer = this.output.context.createBuffer(1,result.samples.length,24000);
      buffer.getChannelData(0).set(result.samples);
      clip.audio.push(buffer);
      clip.complete = result.last;
      this.ready = true;
      this.pump();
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
    const fallback = this.active?.fallback;
    this.cancelJob();
    this.opening = undefined;
    this.replies = [];
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
    if (fallback) {
      this.stopPlayback();
      fallback();
    }
  }

  private cancelJob(): void {
    clearTimeout(this.timer);
    if (this.job) this.worker?.postMessage(null);
    this.job = undefined;
  }

  private stopPlayback(): void {
    this.opening = undefined;
    this.active = undefined;
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.nextStart = 0;
    this.update("");
  }

  stop(): void {
    this.cancelJob();
    this.replies = [];
    this.stopPlayback();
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
