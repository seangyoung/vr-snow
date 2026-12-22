import * as THREE from "three";
import { CharacterMotion, type CharacterFocus } from "./CharacterMotion";

/** Continuous deformation in actor coordinates keeps the separate face, clothes and
 * hands together. Feet stay planted; no runtime skeleton or extra rendering passes. */
export class CharacterIdle {
  readonly motion: CharacterMotion;
  private readonly head = new THREE.Matrix3();
  private readonly shoulders = new THREE.Matrix3();
  private readonly offset = new THREE.Vector3();
  private readonly rotation = new THREE.Matrix4();
  private readonly angles = new THREE.Euler();
  private readonly neck: THREE.Vector3;

  constructor(readonly root: THREE.Object3D, phase: number, seated = false) {
    const id = root.name === "Snow_character" ? "john-snow" : root.name.replace(/_root$/, "");
    this.motion = new CharacterMotion(id, phase, seated);
    const pivot = root.getObjectByName(id === "john-snow" ? "Snow_head" : id + "_head");
    // Snow leans over his desk. Other actors have their own exported neck heights.
    this.neck = new THREE.Vector3(0, pivot?.position.y ?? (seated ? 1.16 : 1.52), id === "john-snow" ? .13 : .035);
    root.updateWorldMatrix(true, true);
    const inverseRoot = root.matrixWorld.clone().invert();
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const actorFromMesh = inverseRoot.clone().multiply(object.matrixWorld);
      const meshFromActor = actorFromMesh.clone().invert();
      const install = (source: THREE.Material) => {
        const material = source.clone();
        material.onBeforeCompile = shader => {
          Object.assign(shader.uniforms, {
            headTurn: { value: this.head }, shoulderTurn: { value: this.shoulders },
            neck: { value: this.neck }, shift: { value: this.offset },
            actorFromMesh: { value: actorFromMesh }, meshFromActor: { value: meshFromActor },
          });
          shader.vertexShader = `
uniform vec3 neck, shift;
uniform mat3 headTurn, shoulderTurn;
uniform mat4 actorFromMesh, meshFromActor;
float headWeight(vec3 p) {
  // The jaw, eyes, hair and beard move as one. Exclude the outer shoulders.
  return smoothstep(-.13, .015, p.y-neck.y) * (1.-smoothstep(.106,.196,abs(p.x)));
}
float upperWeight(vec3 p) {
  return smoothstep(neck.y-.53, neck.y-.11, p.y);
}
vec3 idlePosition(vec3 p) {
  float upper = upperWeight(p);
  vec3 moved = mix(p, shoulderTurn*p, upper);
  vec3 pivot = shoulderTurn*neck;
  moved = mix(moved, headTurn*(moved-pivot)+pivot, headWeight(p));
  moved.x += smoothstep(.24, neck.y, p.y)*shift.x;
  moved.yz += upper*shift.yz;
  return moved;
}
` + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace("#include <beginnormal_vertex>", `
#include <beginnormal_vertex>
vec3 actorNormal = mat3(actorFromMesh) * objectNormal;
vec3 actorPoint = (actorFromMesh * vec4(position, 1.)).xyz;
actorNormal = mix(actorNormal, shoulderTurn*actorNormal, upperWeight(actorPoint));
objectNormal = mat3(meshFromActor) * mix(actorNormal, headTurn*actorNormal, headWeight(actorPoint));
`).replace("#include <begin_vertex>", `
#include <begin_vertex>
transformed = (meshFromActor * vec4(idlePosition((actorFromMesh * vec4(transformed, 1.)).xyz), 1.)).xyz;
`);
        };
        material.customProgramCacheKey = () => "character-attention-v2";
        return material;
      };
      object.material = Array.isArray(object.material) ? object.material.map(install) : install(object.material);
    });
  }
  update(seconds: number, reducedMotion: boolean, focus?: CharacterFocus, companion?: THREE.Vector3, day = 1): void {
    if (reducedMotion) {
      this.head.identity();
      this.shoulders.identity();
      this.offset.set(0,0,0);
      return;
    }
    this.motion.update(seconds, this.root.position, this.root.rotation.y, this.neck.y + .11, focus, companion, day);
    const {yaw, pitch, roll, sway, breath, seated} = this.motion;
    // Compute rotations once per actor. The torso leads a fraction of the turn.
    const twist = yaw * (seated ? .14 : this.motion.id === "steward" ? .09 : .22);
    this.shoulders.setFromMatrix4(this.rotation.makeRotationY(twist));
    this.angles.set(pitch, yaw-twist, roll, "YXZ");
    this.head.setFromMatrix4(this.rotation.makeRotationFromEuler(this.angles));
    this.offset.set(sway, breath, breath*.75 + pitch*.03);
  }
}
