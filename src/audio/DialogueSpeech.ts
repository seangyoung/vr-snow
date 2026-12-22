import { KokoroSpeech } from "./KokoroSpeech";
import { samples, turn } from "./voicePreview";
import type { ActorId, ConversationDefinition } from "../simulation/conversations";
import type { GameState } from "../simulation/gameState";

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

/** Desktop and immersive panels share a single reader. Playback never advances the inquiry. */
export class DialogueSpeech {
  private line?: Line;

  constructor(private readonly kokoro = new KokoroSpeech()) {}

  get playing(): boolean { return !!this.line && this.line.beat !== "sample" && this.kokoro.playing; }
  get supported(): boolean { return this.kokoro.supported; }

  connect(context: AudioContext, master: GainNode): void {
    this.kokoro.connect(context, master);
  }

  prepareOpening(intro: ConversationDefinition): void {
    const first = intro.beats.find(beat => beat.id === intro.start)!;
    const replies = first.choices.map(choice => {
      const beat = intro.beats.find(item => item.id === choice.next)!;
      return turn(beat.actorId ?? intro.actorId,beat.text);
    });
    this.kokoro.prepare([turn(first.actorId ?? intro.actorId, first.text), ...replies]);
  }

  sample(actor: keyof typeof samples, volume: number): void {
    this.stop();
    if (volume > 0) this.read({actor,beat:"sample",text:samples[actor]},volume);
  }
  show(game: DialogueSource | undefined, volume: number): void {
    const line = game && volume > 0 && this.supported ? currentLine(game) : undefined;
    if (this.line?.beat === line?.beat && this.line?.actor === line?.actor && this.line?.text === line?.text) return;
    if (line) this.read(line, volume, game);
    else this.stop();
  }

  private read(line: Line, volume: number, game?: DialogueSource): void {
    this.line = line;
    const replies = game?.getSpokenReplies().map(reply => turn(reply.actorId, reply.text)) ?? [];
    this.kokoro.speak(turn(line.actor, line.text), volume, replies);
  }

  stop(): void {
    this.line = undefined;
    this.kokoro.stop();
  }

  dispose(): void {
    this.line = undefined;
    this.kokoro.dispose();
  }
}
