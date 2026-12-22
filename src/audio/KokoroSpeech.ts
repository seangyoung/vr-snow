import clips from "./kokoro-clips.json" with { type: "json" };
import { clipKey, type Turn } from "./voicePreview";

const files: Record<string,string> = clips;
const base = import.meta.env?.BASE_URL ?? "/";

/** One playing line, with a small shared cache for current and likely next turns. */
export class KokoroSpeech {
  private context?: AudioContext;
  private output?: GainNode;
  private active?: AudioBufferSourceNode;
  private revision = 0;
  private cache = new Map<string, Promise<AudioBuffer>>();
  private lifetime = new AbortController();

  constructor(private readonly request: typeof fetch = (url, init) => fetch(url, init)) {}

  get playing(): boolean { return !!this.active; }
  get supported(): boolean { return !!this.context || typeof AudioContext !== "undefined"; }

  connect(context: AudioContext, master: GainNode): void {
    this.context = context;
    this.output = context.createGain();
    this.output.connect(master);
  }

  private async load(line: Turn): Promise<AudioBuffer> {
    const file = files[clipKey(line)];
    if (!file || !this.context) throw Error("No audio for this turn");
    const cached = this.cache.get(file);
    if (cached) {
      this.cache.delete(file);
      this.cache.set(file, cached);
      return cached;
    }
    const context = this.context;
    const pending = this.request(base + "kokoro/clips/" + file, {signal: this.lifetime.signal})
      .then(response => {
        if (!response.ok) throw Error("Audio request failed " + response.status);
        return response.arrayBuffer();
      }).then(bytes => context.decodeAudioData(bytes));
    this.cache.set(file, pending);
    if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
    try {
      return await pending;
    } catch (error) {
      if (this.cache.get(file) === pending) this.cache.delete(file);
      throw error;
    }
  }

  prepare(lines: Turn[]): void {
    if (this.context) for (const line of lines) void this.load(line).catch(() => {});
  }

  speak(line: Turn, volume: number, replies: Turn[]): void {
    this.stop();
    const revision = this.revision;
    void this.load(line).then(buffer => {
      if (revision !== this.revision || !this.context || !this.output) return;
      const source = this.context.createBufferSource();
      this.output.gain.value = volume;
      source.buffer = buffer;
      source.connect(this.output);
      this.active = source;
      source.onended = () => {
        source.disconnect();
        if (this.active === source) this.active = undefined;
      };
      source.start();
    }).catch(error => {
      if (revision === this.revision) console.warn("Dialogue remains available as text.", error);
    });
    this.prepare(replies);
  }

  stop(): void {
    this.revision++;
    this.active?.stop();
    this.active = undefined;
  }

  dispose(): void {
    this.stop();
    this.lifetime.abort();
    this.cache.clear();
    this.output?.disconnect();
    this.output = undefined;
    this.context = undefined;
  }
}
