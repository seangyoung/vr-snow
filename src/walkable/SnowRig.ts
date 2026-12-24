import { Bone, MathUtils, Object3D } from "three";
import { CharacterMotion, type CharacterFocus } from "./CharacterMotion";
import { SeatedArm, joint } from "./SeatedArm";

// Leave pauses between emphases. These are conversation IDs and beat IDs,
// so edits to the spoken wording and the length of a clip are harmless.
const gestures = new Map<string, "explain" | "indicate">([
  ["snow-introduction/opening", "explain"],
  ["snow-introduction/records", "indicate"],
  ["snow-introduction/limits", "explain"],
  ["snow-day-2/plan", "explain"],
  ["snow-day-3/opening", "explain"],
  ["snow-day-3/conclusion", "indicate"],
  ["snow-recap-1/pattern", "indicate"],
  ["snow-recap-2/opening", "explain"],
  ["snow-recap-3/opening", "explain"],
] as const);

export class SnowRig {
  private readonly motion = new CharacterMotion("john-snow", .6, true);
  private readonly chest: Bone;
  private readonly neck: Bone;
  private readonly head: Bone;
  private readonly left: SeatedArm;
  private readonly right: SeatedArm;
  private lastBeat?: string;
  private gestureStart = -Infinity;
  private pointing = false;
  private amount = 0;
  private lastTime = 0;
  private atRest = true;

  constructor(private readonly root: Object3D) {
    this.chest = joint(root, "spine_03");
    this.neck = joint(root, "neck_01");
    this.head = joint(root, "head");
    this.left = new SeatedArm(root, "l");
    this.right = new SeatedArm(root, "r");
  }

  update(time: number, reducedMotion: boolean, focus?: CharacterFocus) {
    if (reducedMotion) {
      if (this.atRest) return;
      this.atRest = true;
      this.root.traverse(o => { if (o instanceof Bone) o.quaternion.identity(); });
      this.amount = 0;
      this.gestureStart = -Infinity;
      this.lastBeat = undefined;
      return;
    }
    this.atRest = false;
    const dt = MathUtils.clamp(time-this.lastTime, 0, .1);
    this.lastTime = time;
    const beat = focus?.actor === "john-snow" ? focus.beat : undefined;
    const gesture = beat && beat !== this.lastBeat ? gestures.get(beat) : undefined;
    if (gesture && time-this.gestureStart > 3 && this.amount < .001) {
      this.gestureStart = time;
      this.pointing = gesture === "indicate";
    }
    if (!beat) this.gestureStart = -Infinity;
    this.lastBeat = beat;
    const age = time - this.gestureStart;
    const lift = MathUtils.smoothstep(age, .26, .93);
    const settle = MathUtils.smoothstep(age, 1.23, 2.25);
    this.amount = MathUtils.damp(this.amount, beat ? lift-settle : 0, 10, dt);
    const m = this.motion;
    m.update(time, this.root.position, this.root.rotation.y, 1.275, focus);
    const glance = this.pointing ? this.amount : 0;
    const pitch = MathUtils.lerp(m.pitch, .55, glance);
    const yaw = MathUtils.lerp(m.yaw, -.11, glance);
    this.chest.rotation.set(.06*pitch + .15*glance + m.breath, .12*yaw, -1.6*m.sway);
    this.neck.rotation.set(.39*pitch, .33*yaw, .4*m.roll, "YXZ");
    this.head.rotation.set(.55*pitch, .55*yaw, .6*m.roll, "YXZ");
    this.left.pose(this.pointing ? 0 : this.amount, false);
    this.right.pose(glance, true);
  }
}
