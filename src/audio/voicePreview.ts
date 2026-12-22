import type { ActorId } from "../simulation/conversations";

export const cast = {
  "john-snow": "bm_george", survey: "bm_george", whitehead: "bm_fable",
  registrar: "bm_daniel", steward: "bm_lewis", "brewery-owner": "bm_fable",
  "water-householder": "bm_daniel", "away-householder": "bm_lewis",
  "resident-west": "bm_lewis", "resident-east": "bm_daniel",
  porter: "bm_george", messenger: "bm_fable",
  "board-chair": "bm_daniel", "board-tradesman": "bm_fable", "board-guardian": "bm_lewis",
  survivor: "bf_emma", seamstress: "bf_isabella", laundress: "bf_alice",
  "factory-worker": "bf_lily", pump: "bf_emma", "workhouse-pump": "bf_emma",
} as const satisfies Record<ActorId, string>;

export type Voice = typeof cast[ActorId];
export type Turn = { voice: Voice; text: string; rate: number };
const rates: Record<ActorId, number> = {
  "john-snow": .95, survey: .95, whitehead: 1.04, registrar: 1.02, steward: .93,
  "brewery-owner": 1.03, "water-householder": 1.01, "away-householder": .90,
  "resident-west": 1.06, "resident-east": .94, porter: .99, messenger: 1.08,
  "board-chair": .91, "board-tradesman": 1.05, "board-guardian": .97,
  survivor: .91, seamstress: 1.04, laundress: .96, "factory-worker": 1.01,
  pump: .98, "workhouse-pump": .98,
};

export function turn(actor: ActorId, text: string): Turn {
  return {voice:cast[actor],text:spokenText(text),rate:rates[actor]};
}

export const clipKey = ({voice,rate,text}: Turn) => JSON.stringify([voice,rate,text]);

export const samples = {
  "john-snow": "I suspect the Cholera is water-borne. Will you help me find its source?",
  survivor: "Sometimes he brought back a jug from the Broad Street pump. We liked it, and he was coming this way anyway.",
} as const;

export function spokenText(text: string): string {
  return text.replace(/\b(\d+)m (\d+)s\b/g, (_, minutes, seconds) =>
    Number(minutes) + " minute" + (Number(minutes) === 1 ? "" : "s") +
    (Number(seconds) ? " and " + Number(seconds) + " second" + (Number(seconds) === 1 ? "" : "s") : ""));
}
