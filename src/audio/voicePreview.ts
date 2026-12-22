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
export type Engine = "Kokoro" | "Flite";
export type Turn = { voice: Voice; text: string; rate: number };
export type Request = Turn & { id: number; index: number };
export type Result = { id: number; samples: Float32Array; last: boolean } | { id: number; error: string };
export const samples = {
  "john-snow": "I suspect the Cholera is water-borne. Will you help me find its source?",
  survivor: "Sometimes he brought back a jug from the Broad Street pump. We liked it, and he was coming this way anyway.",
} as const;

export function spokenText(text: string): string {
  return text.replace(/\b(\d+)m (\d+)s\b/g, (_, minutes, seconds) =>
    Number(minutes) + " minute" + (Number(minutes) === 1 ? "" : "s") +
    (Number(seconds) ? " and " + Number(seconds) + " second" + (Number(seconds) === 1 ? "" : "s") : ""));
}
