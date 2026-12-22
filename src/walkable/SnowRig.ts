import { Bone, Euler, MathUtils, Object3D, Quaternion, Vector3 } from "three";
import { CharacterMotion, type CharacterFocus } from "./CharacterMotion";

function joint(root: Object3D, name: string): Bone {
  const bone = root.getObjectByName(name);
  if (!(bone instanceof Bone)) throw new Error(`Missing seated joint ${name}`);
  return bone;
}

// The seated bind pose has actor-aligned joint axes. Solve each arm from
// shoulder to wrist so a shift of the chest won't drag a resting palm.
class DeskArm {
  private readonly upper: Bone;
  private readonly forearm: Bone;
  private readonly hand: Bone;
  private readonly fingers: Bone[][];
  private readonly rest = new Vector3();
  private readonly pole = new Vector3();
  private readonly upperAxis = new Vector3();
  private readonly lowerAxis = new Vector3();
  private readonly a: number;
  private readonly b: number;
  private readonly inward: number;
  private readonly axis = new Vector3();
  private readonly elbow = new Vector3();
  private readonly wrist = new Vector3();
  private readonly turn = new Euler();
  private readonly upperRotation = new Quaternion();
  private readonly lowerRotation = new Quaternion();
  private readonly handRotation = new Quaternion();

  constructor(root: Object3D, side: "l" | "r") {
    this.upper = joint(root, "upperarm_" + side);
    this.forearm = joint(root, "lowerarm_" + side);
    this.hand = joint(root, "hand_" + side);
    this.fingers = ["index", "middle", "ring", "pinky", "thumb"].map(name =>
      [1,2,3].map(i => joint(root, `${name}_0${i}_${side}`)));
    this.inward = side === "r" ? 1 : -1;
    this.a = this.forearm.position.length();
    this.b = this.hand.position.length();
    this.upperAxis.copy(this.forearm.position).normalize();
    this.lowerAxis.copy(this.hand.position).normalize();
    this.hand.getWorldPosition(this.rest);
    this.axis.addVectors(this.forearm.position, this.hand.position).normalize();
    this.pole.copy(this.forearm.position);
    this.pole.addScaledVector(this.axis, -this.pole.dot(this.axis)).normalize();
  }

  pose(amount: number, point: boolean) {
    const across = this.inward * amount;
    this.wrist.set((point ? .027 : .05)*across, (point ? .118 : .128)*amount, (point ? .117 : -.036)*amount);
    this.wrist.add(this.rest);
    this.upper.getWorldPosition(this.axis);
    this.axis.subVectors(this.wrist, this.axis);
    const d = MathUtils.clamp(this.axis.length(), Math.abs(this.a-this.b)+.0001, this.a+this.b-.0001);
    this.axis.normalize();
    const along = (this.a*this.a - this.b*this.b + d*d) / (2*d);
    const depth = Math.sqrt(Math.max(0, this.a*this.a - along*along));
    this.elbow.copy(this.pole).addScaledVector(this.axis, -this.pole.dot(this.axis)).normalize();
    this.elbow.multiplyScalar(depth).addScaledVector(this.axis, along);
    this.upperRotation.setFromUnitVectors(this.upperAxis, this.elbow.normalize());
    this.lowerRotation.setFromUnitVectors(this.lowerAxis, this.axis.multiplyScalar(d).addScaledVector(this.elbow,-this.a).normalize());
    this.handRotation.setFromEuler(this.turn.set((point ? .37 : -.26)*amount, (point ? .015 : .32)*across, (point ? .41 : .79)*across, "YXZ"));

    // Convert absolute rotations back into each joint's parent frame.
    this.upper.quaternion.setFromRotationMatrix(this.upper.parent!.matrixWorld).invert().multiply(this.upperRotation);
    this.forearm.quaternion.copy(this.upperRotation).invert().multiply(this.lowerRotation);
    this.hand.quaternion.copy(this.lowerRotation).invert().multiply(this.handRotation);
    for (let i=0; i<this.fingers.length; i++) {
      const [base, mid, tip] = this.fingers[i];
      const curl = (point ? (i === 0 ? .055 : .94) : .12 + i*.042) * amount;
      if (i === 4) base.rotation.y = -.18 * across;
      else {
        base.rotation.x = .55 * curl;
        mid.rotation.x = curl;
        tip.rotation.x = .6 * curl;
      }
    }
  }
}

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
  private readonly left: DeskArm;
  private readonly right: DeskArm;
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
    this.left = new DeskArm(root, "l");
    this.right = new DeskArm(root, "r");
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
