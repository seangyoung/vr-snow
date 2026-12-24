import { Bone, Euler, MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from "three";

export function joint(root: Object3D, name: string): Bone {
  const bone = root.getObjectByName(name);
  if (!(bone instanceof Bone)) throw new Error(`Missing joint ${name}`);
  return bone;
}

// The seated bind pose has actor-aligned joint axes. Solve each arm from
// shoulder to wrist so a shift of the chest won't drag a resting palm.
export class SeatedArm {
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

  private readonly parentFrame = new Matrix4();
  constructor(private readonly root: Object3D, side: "l" | "r", prefix = "") {
    this.upper = joint(root, prefix + "upperarm_" + side);
    this.forearm = joint(root, prefix + "lowerarm_" + side);
    this.hand = joint(root, prefix + "hand_" + side);
    this.fingers = ["index", "middle", "ring", "pinky", "thumb"].map(name =>
      [1,2,3].map(i => joint(root, prefix + `${name}_0${i}_${side}`)));
    this.inward = side === "r" ? 1 : -1;
    this.a = this.forearm.position.length();
    this.b = this.hand.position.length();
    this.upperAxis.copy(this.forearm.position).normalize();
    this.lowerAxis.copy(this.hand.position).normalize();
    root.worldToLocal(this.hand.getWorldPosition(this.rest));
    this.axis.addVectors(this.forearm.position, this.hand.position).normalize();
    this.pole.copy(this.forearm.position);
    this.pole.addScaledVector(this.axis, -this.pole.dot(this.axis)).normalize();
  }

  pose(amount: number, point: boolean, lap = false) {
    const across = this.inward * amount;
    this.wrist.set((point ? .027 : .05)*across, (point ? .118 : .128)*amount, (point ? .117 : -.036)*amount);
    if (lap) this.wrist.set(.025*across, .16*amount, .047*amount);
    this.wrist.add(this.rest);
    // Work in the actor's frame, even if the chair faces across the table.
    this.upper.updateWorldMatrix(true, false);
    this.parentFrame.copy(this.root.matrixWorld).invert().multiply(this.upper.parent!.matrixWorld);
    this.axis.copy(this.upper.position).applyMatrix4(this.parentFrame);
    this.axis.subVectors(this.wrist, this.axis);
    const d = MathUtils.clamp(this.axis.length(), Math.abs(this.a-this.b)+.0001, this.a+this.b-.0001);
    this.axis.normalize();
    const along = (this.a*this.a - this.b*this.b + d*d) / (2*d);
    const depth = Math.sqrt(Math.max(0, this.a*this.a - along*along));
    this.elbow.copy(this.pole).addScaledVector(this.axis, -this.pole.dot(this.axis)).normalize();
    this.elbow.multiplyScalar(depth).addScaledVector(this.axis, along);
    this.upperRotation.setFromUnitVectors(this.upperAxis, this.elbow.normalize());
    this.lowerRotation.setFromUnitVectors(this.lowerAxis, this.axis.multiplyScalar(d).addScaledVector(this.elbow,-this.a).normalize());
    if (lap) this.handRotation.setFromEuler(this.turn.set(-.46*amount, -.16*across, .97*across, "YXZ"));
    else this.handRotation.setFromEuler(this.turn.set((point ? .37 : -.26)*amount, (point ? .015 : .32)*across, (point ? .41 : .79)*across, "YXZ"));

    // Convert absolute rotations back into each joint's parent frame.
    this.upper.quaternion.setFromRotationMatrix(this.parentFrame).invert().multiply(this.upperRotation);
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
