import { MathUtils, type Vector3 } from "three";
import type { ActorId } from "../simulation/conversations";

export interface CharacterFocus {
  viewer: Vector3;
  actor?: ActorId;
  beat?: string;
  speaking: boolean;
  pump?: Vector3;
}

type Point = { x: number; y: number; z: number };
const { clamp, smoothstep, damp } = MathUtils;

// Local yaw and downward pitch, in radians. Alternate a task with a second
// point of interest, leaving a few seconds of stillness between looks.
const looks: Record<string, readonly [number, number, number, number]> = {
  whitehead: [-.62, .04, .52, -.12],
  "resident-east": [.46, -.08, -.32, .2],
  "resident-west": [-.46, .02, .48, .06],
  porter: [-.54, .16, .42, -.06],
  messenger: [.64, .02, -.37, .1],
  "john-snow": [-.20, .38, .34, .20],
  registrar: [.14, .36, -.34, .04],
  survivor: [-.95, .14, .08, .31],
  steward: [.32, .36, -.48, .02],
  "water-householder": [-.72, .28, .28, .05],
  "away-householder": [-.24, .33, .45, .03],
  "factory-worker": [.51, .06, -.26, .32],
  "factory-assistant": [-.23, .06, .48, .29],
  "board-chair": [.43, -.04, -.63, .08],
  "board-tradesman": [-.63, .03, .41, .14],
  "board-guardian": [.6, .08, -.38, .15],
  "board-snow": [-.74, .04, -.26, .22],
};
const neutral = [0, .09, .21, .04] as const;
const newspaper = [.38, .37, -.48, .02] as const;
const partners: Record<string,string> = {
  seamstress:"laundress", laundress:"seamstress", edward:"john", john:"edward",
};

// A brief, rounded gesture with a definite end, rather than continuous bobbing.
function pulse(t: number, center: number, width: number): number {
  return 1 - smoothstep(Math.abs(t-center), 0, width);
}

function bearingTo(x: number, z: number, facing: number): number {
  return MathUtils.euclideanModulo(Math.atan2(x,z) - facing + Math.PI, 2*Math.PI) - Math.PI;
}

export class CharacterMotion {
  // Shared timing keeps the arms in step with the speaker's nods.
  exchangeAge?: number;
  yaw = 0;
  pitch = 0;
  roll = 0;
  sway = 0;
  breath = 0;
  private lastTime?: number;
  private nearby = false;
  private glanceStart = 0;
  private glanceUntil = 0;
  private nextGlance = 0;
  private lastBeat?: string;
  private lineStart = 0;
  private readonly speed: number;
  readonly partner?: string;

  constructor(readonly id: string, private readonly phase: number, readonly seated: boolean) {
    this.speed = 1 + .14 * Math.sin(phase * 1.71);
    this.partner = partners[id];
  }

  update(time: number, origin: Point, facing: number, eyeHeight: number,
         focus?: CharacterFocus, companion?: Point, day = 1): void {
    this.exchangeAge = undefined;
    const dt = clamp(time - (this.lastTime ?? time), 0, .1);
    const reset = this.lastTime === undefined || time - this.lastTime > 1;
    if (reset) {
      this.nearby = false;
      this.glanceUntil = 0;
      this.nextGlance = time;
    }
    this.lastTime = time;
    const t = time * this.speed + this.phase;
    const cycle = t % 16;
    const first = smoothstep(cycle, .3, 1.3) * (1 - smoothstep(cycle, 5.3, 6.5));
    const second = smoothstep(cycle, 8, 9.2) * (1 - smoothstep(cycle, 11.6, 12.4));
    const look = this.id === "resident-west" && day === 3 ? newspaper : looks[this.id] ?? neutral;
    let yaw = first * look[0] + second * look[2];
    if (focus?.pump && (this.id === "whitehead" || this.id === "resident-east" || this.id === "resident-west")) {
      const pump = bearingTo(focus.pump.x-origin.x, focus.pump.z-origin.z, facing);
      if (Math.abs(pump) < 1.3) yaw = first * look[0] + second * clamp(pump, -.97, .97);
    }
    let pitch = first * look[1] + second * look[3];
    let tilt = .038 * Math.sin(t * .81) * (first + second);
    let emphasis = 0;

    const viewer = focus?.viewer;
    const dx = viewer ? viewer.x - origin.x : 0;
    const dz = viewer ? viewer.z - origin.z : 0;
    const distance = Math.hypot(dx, dz);
    const bearing = bearingTo(dx,dz,facing);
    // Hysteresis keeps a stationary visitor from repeatedly triggering a glance.
    if (distance > 3.5 || Math.abs(bearing) > 1.94) this.nearby = false;
    if (viewer && !this.nearby && distance < 2.7 && Math.abs(bearing) < 1.57) {
      this.nearby = true;
      if (time >= this.nextGlance && !focus?.actor) {
        this.glanceStart = time + (this.id === "john" || this.id === "laundress" ? .52 : .09);
        this.glanceUntil = this.glanceStart + 1.25 + .3 * Math.cos(this.phase);
        this.nextGlance = time + 7;
      }
    }

    const actor = focus?.actor;
    const brewer = actor === "brewery-owner" && (this.id === "john" || this.id === "edward");
    const addressed = actor === this.id || (actor === "john-snow" && this.id === "board-snow") || brewer;
    const boardListener = this.id.startsWith("board-") && !addressed && !!companion;
    if (!addressed) this.lastBeat = undefined;
    if (actor) this.glanceUntil = 0;
    if (viewer && (addressed || (time >= this.glanceStart && time < this.glanceUntil && this.nearby))) {
      // Do not swivel through 180 degrees when the visitor passes behind.
      yaw = clamp(bearing, -1.02, 1.02) * (1 - smoothstep(Math.abs(bearing), 1.95, 2.78));
      pitch = clamp(Math.atan2(origin.y + eyeHeight - viewer.y, Math.max(.45, distance)), -.3, .34);
      const beat = addressed ? focus.beat : undefined;
      if (beat !== this.lastBeat) this.lineStart = time;
      this.lastBeat = beat;
      const age = time - this.lineStart;
      const lead = !brewer || this.id === "edward";
      // Brief acknowledgment also works for text-only play. Continue the
      // emphasis only while the actual dialogue clip is playing.
      if (addressed) {
        emphasis = pulse(age, lead ? .48 : 1.32, .34);
        if (lead && focus.speaking) {
          const phrase = age % 5.9;
          emphasis += pulse(phrase, 2.43, .34) + .62 * pulse(phrase, 2.99, .25) + .75 * pulse(phrase, 4.72, .49);
          yaw += .055 * Math.sin(t * 2.1);
        }
        if (brewer && !lead && companion) {
          const towardEdward = bearingTo(companion.x-origin.x, companion.z-origin.z, facing);
          const listening = 1 - smoothstep(age,.32,.88) + pulse(age % 7,4.7,1.3);
          yaw = MathUtils.lerp(yaw,clamp(towardEdward,-1,1),listening);
        }
      }
    } else if (this.id === "factory-assistant" && actor === "factory-worker") {
      // The worker is to the assistant's left across the benches.
      yaw = -.29;
      pitch = .11;
      emphasis = .62*pulse(cycle, 4, .54);
    } else if (companion && (boardListener || this.partner)) {
      const target = bearingTo(companion.x-origin.x, companion.z-origin.z, facing);
      if (boardListener) {
        // Listeners occasionally consult the table rather than tracking every motion.
        const map = pulse(cycle, 10, 1.9);
        yaw = clamp(target,-.94,.94) * (1-map);
        pitch = .27 * map + (actor === 'john-snow' ? -.07 : .06);
        emphasis = pulse(cycle, 4, .42);
      } else {
        // Each pair shares a clock. The listener answers the other's gesture
        // with a delayed nod before taking the next turn.
        const street = this.id === "seamstress" || this.id === "laundress";
        const exchange = (time * (street ? 1 : .87) + (street ? day*2 : 6)) % 14;
        const starts = this.id === "seamstress" || this.id === "edward";
        const speaking = starts === (exchange < 6);
        const beat = exchange < 6 ? exchange : exchange-6;
        const pause = smoothstep(exchange,11,12) * (1-smoothstep(exchange,13,14));
        yaw = clamp(target,-1.04,1.04) * (1-.78*pause);
        pitch = .12 * pause;
        if (actor !== this.partner) {
          if (speaking) this.exchangeAge = beat;
          emphasis = speaking ? .9*pulse(beat,1,.42)+.7*pulse(beat,3.65,.35)
            : pulse(beat,2.06,.36)+.58*pulse(beat,2.63,.29);
          tilt = speaking ? -.07*Math.sin(beat*1.5) : .07;
          if (speaking) yaw *= 1-.25*pulse(beat,3,.84);
        }
      }
    }

    const step = reset ? 1 : 1-Math.exp(-6*dt);
    const yawDelta = (yaw + .026*Math.sin(t*1.7) - this.yaw)*step;
    this.yaw += reset ? yawDelta : clamp(yawDelta, -3.35*dt, 3.35*dt);
    this.pitch += (pitch + .139*emphasis + .012*Math.sin(t*1.23) - this.pitch)*step;
    this.roll += (tilt - this.roll)*step;
    this.sway = damp(this.sway, (this.seated ? .011 : .024) * Math.sin(t*.62), 3, dt);
    this.breath = .0045 * Math.sin(t*1.49) + .001 * Math.sin(t*2.06);
  }
}
