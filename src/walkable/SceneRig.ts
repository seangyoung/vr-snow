import { Bone, MathUtils, Object3D, SkinnedMesh, Vector3 } from "three";
import { CharacterMotion, type CharacterFocus } from "./CharacterMotion";
import { SeatedArm, joint } from "./SeatedArm";

// glTF places skinned batches beside their skeleton. Group them by actor so
// culling follows each day's street placement, with room for a raised hand.
export function groupSkins(model: Object3D, street = false) {
  for (const mesh of [...model.children]) {
    if (!(mesh instanceof SkinnedMesh)) continue;
    const root = mesh.skeleton.bones[0].parent!;
    root.add(mesh);
    // In the street the baked shade stays fixed as heads turn. Reuse the
    // existing sky texture to fill the shaded side without a realtime light.
    if (street && mesh.material.envMap) mesh.material.envMapIntensity = .52;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    mesh.boundingSphere = mesh.geometry.boundingSphere!.clone();
    mesh.boundingSphere.radius += .72;
  }
  model.updateMatrixWorld(true);
}

class StandingArm {
  private readonly upper: Bone;
  private readonly lower: Bone;
  private readonly wrist: Bone;
  private readonly fingers: Bone[];
  private readonly inward: number;

  constructor(root: Object3D, id: string, side: "l" | "r") {
    const get = (name: string) => joint(root, id + "_" + name + "_" + side);
    this.upper = get("upperarm");
    this.lower = get("lowerarm");
    this.wrist = get("hand");
    this.fingers = ["index", "middle", "ring", "pinky"].map(digit => get(digit + "_02"));
    this.inward = side === "r" ? 1 : -1;
  }

  pose(lift: number, open: number, drift: number, tucked: boolean, sweep: number) {
    const sign = this.inward;
    // The relaxed palms face the thighs. Lead from the shoulder, bend
    // the elbow, then turn the palm out as the hand clears the torso.
    // The registrar has a high counter close to his waist. Draw his elbow
    // back before lifting the hand so the fingers clear the front of it.
    const bend = tucked ? .29 : -.33;
    this.upper.rotation.set(drift + bend*lift, sign*((tucked ? .85 : .38)*lift + sweep), -sign*.04*lift, "YXZ");
    this.lower.rotation.set((tucked ? -2.19 : -1.18)*lift, sign*.09*lift, 0);
    this.wrist.rotation.set(-.13*lift, -sign*.87*open, sign*.08*lift, "XYZ");
    for (let i=0; i<this.fingers.length; i++) {
      this.fingers[i].rotation.z = sign * ((.085 + i*.042)*lift - .10*open);
    }
  }
}

// Direction, amplitude and palm turn for an individual's characteristic gesture.
// A positive direction uses the right hand, leaving the left free to hold a prop.
const styles: Record<string, [number, number]> = {
  whitehead: [.94,.44], registrar: [-.97,.68], steward: [.83,.78],
  survivor: [.52,.4], "water-householder": [-.68,.8], "away-householder": [.87,.6],
  "resident-west": [.71,.74], "resident-east": [-.76,.46],
  seamstress: [-.83,.86], laundress: [.72,.48], porter: [.88,.73], messenger: [-.68,.57],
  edward: [-.93,.76], john: [.75,.49], "factory-worker": [.79,.79],
  "board-chair": [.98,.7], "board-guardian": [-.82,.52], "board-tradesman": [.74,.54],
  "board-snow": [.97,.92],
};

function gesture(age: number) {
  return MathUtils.smoothstep(age,.18,.97) * (1-MathUtils.smoothstep(age,1.32,2.49));
}

export class SceneRig {
  readonly motion: CharacterMotion;
  private readonly neck: Bone;
  private readonly head: Bone;
  private readonly chest: Bone;
  private readonly eyeHeight: number;
  private readonly arms: [StandingArm, StandingArm] | [SeatedArm, SeatedArm];
  private lastBeat?: string;
  private cue = "";
  private start = -Infinity;
  private lastTime?: number;
  private lift = 0;
  private open = 0;
  private strength = 1;
  private glance = 0;
  private glanceYaw = 0;
  private glancePitch = 0;
  private sweep = 0;
  private gestureSide = 0;

  constructor(readonly root: Object3D, id: string, phase: number, seated: boolean) {
    this.motion = new CharacterMotion(id,phase,seated);
    this.neck = joint(root, id+"_neck_01");
    this.head = joint(root, id+"_head");
    this.chest = joint(root, id+"_spine_03");
    this.eyeHeight = root.worldToLocal(this.head.getWorldPosition(new Vector3())).y + .054;
    this.arms = seated
      ? [new SeatedArm(root,"r",id+"_"),new SeatedArm(root,"l",id+"_")]
      : [new StandingArm(root,id,"r"),new StandingArm(root,id,"l")];
  }

  update(time: number, reduced: boolean, focus?: CharacterFocus, companion?: Vector3, day = 1) {
    const m = this.motion, id = m.id;
    if (reduced) {
      if (this.lastTime !== undefined) this.root.traverse(o => { if (o instanceof Bone) o.quaternion.identity(); });
      this.lastTime = this.lastBeat = undefined;
      this.cue = "";
      this.start = -Infinity;
      this.lift = this.open = this.sweep = this.glance = 0;
      return;
    }
    if (this.lastTime !== undefined && time-this.lastTime > 1) {
      this.lift = this.open = this.sweep = this.glance = 0;
      this.start = -Infinity;
    }
    const dt = MathUtils.clamp(time-(this.lastTime ?? time),0,.1);
    this.lastTime = time;
    m.update(time,this.root.position,this.root.rotation.y,this.eyeHeight,focus,companion,day);
    const speaking = focus?.actor === id || (id === "edward" && focus?.actor === "brewery-owner")
      || (id === "board-snow" && focus?.actor === "john-snow");
    const beat = speaking ? focus?.beat : undefined;
    const style = styles[id];
    const changed = beat !== this.lastBeat;
    if (changed) this.cue = beat?.slice(beat.lastIndexOf("/")+1) ?? "";
    const cue = this.cue;
    // Leave the short acknowledgments to the head and eyes.
    const keyLine = cue === "opening" || cue === "followup" || cue === "follow"
      || cue === "rumor" || cue === "skepticism" || cue === "limits"
      || cue === "answer-2" || id.startsWith("board-");
    if (style && beat && changed && time-this.start > 3 && keyLine && cue !== "conclusion") {
      this.start = time;
      // The bed, pump and hand-held paper are in different directions.
      this.glanceYaw = id === "survivor" && (cue === "opening" || cue === "answer-2") ? -.98
        : id === "steward" && cue === "limits" ? 1.12
        : id === "resident-west" && day === 3 && (cue === "opening" || cue === "rumor") ? .37
        : id === "registrar" && cue === "followup" ? -.08 : 0;
      this.glancePitch = id === "steward" ? .07 : id === "survivor" ? .21 : .5;
      this.strength = cue === "opening" || id.startsWith("board-") || cue === "skepticism" ? 1 : .78;
      this.gestureSide = style[0] < 0 ? 1 : 0;
      if ((cue === "followup" || cue === "answer-2") && id !== "steward" && id !== "resident-west") {
        this.gestureSide = 1-this.gestureSide;
      }
    }
    if (!beat) this.start = -Infinity;
    this.lastBeat = beat;
    const age = time-this.start;
    if (m.exchangeAge !== undefined && style && this.lift < .01) this.gestureSide = style[0]<0 ? 1 : 0;
    const amount = m.exchangeAge === undefined ? gesture(age)*this.strength : gesture(m.exchangeAge)*.78;
    this.lift = MathUtils.damp(this.lift, style ? amount*Math.abs(style[0]) : 0, 9, dt);
    this.open = MathUtils.damp(this.open, this.lift*(style?.[1] ?? 0), 8, dt);

    // Remember the target while the glance fades, including after dismissal.
    this.glance = MathUtils.damp(this.glance, this.glanceYaw ? gesture(age) : 0, 7, dt);
    const sweep = cue === "followup" || cue === "limits";
    this.sweep = MathUtils.damp(this.sweep, sweep ? .49*this.lift : 0, 6, dt);
    const yaw = MathUtils.lerp(m.yaw,this.glanceYaw,this.glance);
    const pitch = MathUtils.lerp(m.pitch,this.glancePitch,this.glance);
    const twist = yaw*(m.seated ? .12 : id === "steward" ? .09 : .20);
    const shake = cue === "skepticism" && age < 2.5 ? .13*Math.sin(age*9)*gesture(age) : 0;
    this.chest.rotation.set(.045*pitch + m.breath + .027*this.lift, twist, -1.36*m.sway,"YXZ");
    this.neck.rotation.set(.36*pitch,.35*(yaw-twist),.35*m.roll,"YXZ");
    this.head.rotation.set(.59*pitch,.65*(yaw-twist)+shake,.65*m.roll,"YXZ");
    for (let i=0; i<2; i++) {
      const arm = this.arms[i];
      const active = i === this.gestureSide;
      const lift = active ? this.lift : 0;
      if (arm instanceof SeatedArm) arm.pose(lift,false,true);
      else if (!(id === "steward" && i === 1)) {
        const drift = m.breath*2 + (i===0 ? m.sway : -m.sway);
        arm.pose(lift,active ? this.open : 0, drift, id==="registrar", active ? this.sweep : 0);
      }
    }
  }
}
