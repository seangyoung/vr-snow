import { KokoroSpeech } from "./KokoroSpeech";
import { cast as kokoroCast, samples, spokenText, type Engine, type Turn } from "./voicePreview";
import type { ActorId, ConversationDefinition } from "../simulation/conversations";
import type { GameState } from "../simulation/gameState";
import { LocalSpeech } from "./LocalSpeech";

type DialogueSource = Pick<GameState, "getConversationView" | "getFieldworkView" | "getSpokenReplies">;
type Line = { actor: ActorId; beat: string; text: string };

function currentLine(game: DialogueSource): Line | undefined {
  const view = game.getConversationView();
  if (view) return { actor: view.actorId, beat: view.id + "/" + view.beatId, text: view.text };
  const guide = game.getFieldworkView()?.guided;
  // The marker coordinates and measurements change on every drag. Only the
  // spoken instructions identify a new turn at the map table.
  if (guide) return { actor: "john-snow", beat: guide.progress, text: guide.text };
}

// Slots are stable across scenes, even when people are interviewed in a different
// order. Spread the four speakers at the hearing across separate slots first.
type Delivery = { cast: "men" | "women" | "narrator"; slot: number; rate: number; pitch: number };
const snow: Delivery = { cast: "men", slot: 0, rate: .95, pitch: .94 };
const narrator: Delivery = { cast: "narrator", slot: 0, rate: .98, pitch: 1 };
const deliveries: Record<ActorId, Delivery> = {
  "john-snow": snow,
  survey: snow,
  whitehead:          { cast: "men", slot: 1, rate: 1.04, pitch: 1.05 },
  registrar:          { cast: "men", slot: 2, rate: 1.02, pitch: .97 },
  steward:            { cast: "men", slot: 3, rate: .93, pitch: .95 },
  "brewery-owner":    { cast: "men", slot: 4, rate: 1.03, pitch: .91 },
  "water-householder":{ cast: "men", slot: 5, rate: 1.01, pitch: 1.04 },
  "away-householder": { cast: "men", slot: 6, rate: .90, pitch: .96 },
  "resident-west":    { cast: "men", slot: 0, rate: 1.06, pitch: 1.02 },
  "resident-east":    { cast: "men", slot: 2, rate: .94, pitch: .91 },
  porter:             { cast: "men", slot: 3, rate: .99, pitch: .92 },
  messenger:          { cast: "men", slot: 5, rate: 1.08, pitch: 1.07 },
  "board-chair":      { cast: "men", slot: 1, rate: .91, pitch: .89 },
  "board-tradesman":  { cast: "men", slot: 2, rate: 1.05, pitch: .98 },
  "board-guardian":   { cast: "men", slot: 3, rate: .97, pitch: 1.03 },
  survivor:           { cast: "women", slot: 0, rate: .91, pitch: .97 },
  seamstress:         { cast: "women", slot: 1, rate: 1.04, pitch: 1.04 },
  laundress:          { cast: "women", slot: 2, rate: .96, pitch: .93 },
  "factory-worker":   { cast: "women", slot: 3, rate: 1.01, pitch: 1.02 },
  pump: narrator,
  "workhouse-pump": narrator,
};

// Web Speech exposes language and name, but no standard gender field.
// Include the UK variants of macOS Eloquence voices and common browser voices.
const voiceNames = {
  men: /\b(daniel|oliver|arthur|george|ryan|thomas|james|stephen|alex|david|mark|aaron|guy|malcolm|reed|eddy|rocko|male)\b/i,
  women: /\b(serena|stephanie|kate|hazel|susan|sonia|libby|samantha|karen|zira|victoria|ava|moira|martha|sandy|shelley|flo|female)\b/i,
};
const effects = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/i;
const british = (voice: SpeechSynthesisVoice) => /^en[-_]GB\b/i.test(voice.lang);
const priority = (voice: SpeechSynthesisVoice) => {
  if (/\b(Daniel|Serena)\b/i.test(voice.name)) return 0;
  if (/\b(Reed|Shelley)\b/i.test(voice.name)) return 2;
  if (/\b(Eddy|Sandy)\b/i.test(voice.name)) return 3;
  if (/\b(Rocko|Flo)\b/i.test(voice.name)) return 4;
  return 1;
};

function chooseVoice(voices: SpeechSynthesisVoice[], actor: ActorId) {
  const { cast, slot } = deliveries[actor];
  const english = voices.filter(v => /^en(-|_|$)/i.test(v.lang) && !effects.test(v.name));
  const matching = english.filter(v => cast === "narrator" || voiceNames[cast].test(v.name));
  const unknown = english.filter(v => !voiceNames.men.test(v.name) && !voiceNames.women.test(v.name));
  // Prefer a known match. A headset with a single generic voice can still
  // distinguish speakers through cadence and pitch.
  const candidates = matching.length ? matching : unknown.length ? unknown : english;
  const local = candidates.filter(v => v.localService);
  const available = local.length ? local : candidates;
  const uk = available.filter(british);
  const pool = uk.length ? uk : available;
  if (!pool.length) return undefined;
  pool.sort((a,b) => priority(a) - priority(b) || a.name.localeCompare(b.name));
  return pool[slot % pool.length];
}

function turn(actor: ActorId, text: string): Turn {
  return {voice:kokoroCast[actor],text:spokenText(text),rate:deliveries[actor].rate};
}

function browserSpeech(): SpeechSynthesis | undefined {
  try {
    if (typeof SpeechSynthesisUtterance !== "undefined") return window.speechSynthesis;
  } catch { /* Some browsers restrict access to speech services. */ }
}

/** One shared reader for desktop and immersive panels. Playback never advances the inquiry. */
export class DialogueSpeech {
  private line?: Line;
  private engine?: Engine;
  private failed = false;
  readonly kokoro = new KokoroSpeech();

  get voiceLabel(): string {
    if (this.engine === "Kokoro" && this.failed) return "Flite*";
    return this.kokoro.status || this.engine || "";
  }

  select(engine: Engine): void {
    this.stop();
    this.engine = engine;
    this.failed = false;
  }

  prepareOpening(intro: ConversationDefinition): void {
    if (this.engine !== "Kokoro" || this.failed) return;
    const first = intro.beats.find(beat => beat.id === intro.start)!;
    const replies = first.choices.map(choice => {
      const beat = intro.beats.find(item => item.id === choice.next)!;
      return turn(beat.actorId ?? intro.actorId,beat.text);
    });
    this.kokoro.prepare(turn(first.actorId ?? intro.actorId,first.text),replies);
  }

  sample(actor: keyof typeof samples, volume: number): void {
    this.stop();
    if (volume > 0) this.read({actor,beat:"sample",text:samples[actor]},volume);
  }
  private active?: SpeechSynthesisUtterance;
  private startTimer?: ReturnType<typeof setTimeout>;
  private useLocal = false;
  private voices = new Map<ActorId, SpeechSynthesisVoice>();
  constructor(
    private readonly synth = browserSpeech(),
    private readonly utterance = (text: string) => new SpeechSynthesisUtterance(text),
    private readonly local = new LocalSpeech(),
  ) {
    // Trigger asynchronous voice discovery before the first interview.
    try { synth?.getVoices(); } catch { /* The default voice can still work. */ }
  }
  get supported(): boolean { return !!this.synth || this.local.supported; }

  connect(context: AudioContext, master: GainNode): void {
    this.local.connect(context, master);
    this.kokoro.connect(context, master);
  }

  show(game: DialogueSource | undefined, volume: number): void {
    const line = game && volume > 0 && this.supported ? currentLine(game) : undefined;
    if (this.line?.beat === line?.beat && this.line?.actor === line?.actor && this.line?.text === line?.text) return;
    // Let Kokoro adopt an in-flight answer when the player selects it.
    if (!line || this.engine !== "Kokoro" || this.failed) this.stop();
    if (line) this.read(line,volume,game);
  }

  private read(line: Line, volume: number, game?: DialogueSource): void {
    this.line = line;
    const { cast, slot, rate, pitch } = deliveries[line.actor];
    const fallback = (text: string) => {
      if (this.line !== line || !this.local.supported) return;
      this.useLocal = true;
      this.cancelNative();
      this.local.speak(text, cast === "women" ? "slt" : slot % 2 ? "rms" : "awb", pitch, rate, volume);
    };
    if (this.engine === "Kokoro" && !this.failed) {
      const current = turn(line.actor,line.text);
      const replies = game?.getSpokenReplies().map(reply => turn(reply.actorId,reply.text)) ?? [];
      return this.kokoro.speak(current, volume, () => {
        if (this.line !== line) return;
        this.failed = true;
        fallback(current.text);
        this.kokoro.onChange?.();
      }, replies);
    }
    if (this.engine || !this.synth || this.useLocal) return fallback(spokenText(line.text));
    let voice = this.voices.get(line.actor);
    if (!voice) {
      try {
        voice = chooseVoice(this.synth.getVoices(), line.actor);
        if (voice) this.voices.set(line.actor, voice);
      } catch { /* Use the browser's default English voice. */ }
    }
    // Short utterances avoid engines truncating long paragraphs. Enqueue only
    // one sentence at a time so an interrupted turn cannot leave a backlog.
    const sentences = spokenText(line.text).split(/(?<!(?:Dr|Mr|Mrs|St)\.)(?<=[.!?])\s+/);
    const speak = (index: number) => {
      if (this.line !== line || index >= sentences.length) return;
      try {
        const utterance = this.utterance(sentences[index]);
        utterance.lang = voice?.lang || "en-GB";
        if (voice) utterance.voice = voice;
        utterance.volume = volume;
        utterance.rate = rate;
        utterance.pitch = pitch;
        utterance.onstart = () => {
          if (this.active === utterance) clearTimeout(this.startTimer);
        };
        utterance.onend = () => {
          if (this.active !== utterance) return;
          clearTimeout(this.startTimer);
          this.active = undefined;
          speak(index + 1);
        };
        const retry = () => {
          if (this.active === utterance) fallback(sentences.slice(index).join(" "));
        };
        utterance.onerror = retry;
        this.active = utterance;
        // Some browsers expose the API but never start or report an error.
        if (this.local.supported) this.startTimer = setTimeout(retry, 3000);
        this.synth!.speak(utterance);
      } catch { fallback(sentences.slice(index).join(" ")); }
    };
    speak(0);
  }

  private cancelNative(): void {
    clearTimeout(this.startTimer);
    if (!this.active) return;
    this.active = undefined;
    try { this.synth?.cancel(); } catch { /* Text remains available. */ }
  }

  stop(): void {
    this.line = undefined;
    this.cancelNative();
    this.local.stop();
    this.kokoro.stop();
  }

  dispose(): void {
    this.stop();
    this.local.dispose();
    this.kokoro.dispose();
  }
}
