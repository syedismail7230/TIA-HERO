import * as THREE from 'three';
import type { InteractionMode, MovementMode } from '../types/hero';

interface BoneBinding {
  bone: THREE.Object3D;
  restQuat: THREE.Quaternion;
  restParentPivotQuat: THREE.Quaternion;
  restParentPivotQuatInv: THREE.Quaternion;
}

export interface RigUpdateOutput {
  excited: number;
  hoverBlend: number;
  walkBlend: number;
  worldX: number;
  worldZ: number;
  liftY: number;
  heading: number;
}

// Pre-allocated math helpers (zero GC allocations inside render loop)
const _pivotEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _pivotDeltaQuat = new THREE.Quaternion();
const _localDeltaQuat = new THREE.Quaternion();
const _pivotWorldQuatInv = new THREE.Quaternion();

function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Applies a rotation delta specified in the character-pivot frame (+Z forward, +Y up, +X character-left)
 * directly onto a Mixamo bone regardless of its local rest orientation.
 * Euler order 'YXZ' applies Z (elevation from T-pose) first, then X (pitch), then Y (yaw swing forward/lateral).
 */
function applyCharacterDelta(
  binding: BoneBinding | null,
  pitchX: number,
  yawY: number,
  rollZ: number,
  order: THREE.EulerOrder = 'YXZ',
): void {
  if (!binding) return;
  _pivotEuler.set(pitchX, yawY, rollZ, order);
  _pivotDeltaQuat.setFromEuler(_pivotEuler);

  _localDeltaQuat
    .copy(binding.restParentPivotQuatInv)
    .multiply(_pivotDeltaQuat)
    .multiply(binding.restParentPivotQuat);

  binding.bone.quaternion.copy(_localDeltaQuat).multiply(binding.restQuat);
}

const ROAM_RADIUS = 1.25;
const MAX_WALK_RADIUS = 2.05;
const SHOULDER_HEIGHT = 1.08;

export class TiaRigController {
  private readonly rootGroup: THREE.Group;

  // Mixamo Core Spine & Head
  private hips: BoneBinding | null = null;
  private spine: BoneBinding | null = null;
  private spine1: BoneBinding | null = null;
  private spine2: BoneBinding | null = null;
  private neck: BoneBinding | null = null;
  private head: BoneBinding | null = null;

  // Mixamo Left Arm (+X side)
  private leftShoulder: BoneBinding | null = null;
  private leftArm: BoneBinding | null = null;
  private leftForeArm: BoneBinding | null = null;
  private leftHand: BoneBinding | null = null;
  private leftFingers: BoneBinding[] = [];

  // Mixamo Right Arm (-X side)
  private rightShoulder: BoneBinding | null = null;
  private rightArm: BoneBinding | null = null;
  private rightForeArm: BoneBinding | null = null;
  private rightHand: BoneBinding | null = null;
  private rightFingers: BoneBinding[] = [];

  // Mixamo Left Leg (+X side)
  private leftUpLeg: BoneBinding | null = null;
  private leftLeg: BoneBinding | null = null;
  private leftFoot: BoneBinding | null = null;
  private leftToe: BoneBinding | null = null;

  // Mixamo Right Leg (-X side)
  private rightUpLeg: BoneBinding | null = null;
  private rightLeg: BoneBinding | null = null;
  private rightFoot: BoneBinding | null = null;
  private rightToe: BoneBinding | null = null;

  // Smoothly damped cursor, 3D chase target & per-arm hand-reach states
  private smoothCursorX = 0;
  private smoothCursorY = 0;
  private smoothWorldCursorX = 0;
  private smoothWorldCursorY = 1.1;
  private smoothWorldCursorZ = 0.55;
  private reachBlendL = 0;
  private reachBlendR = 0;
  private airHopBlend = 0;
  private hoverBlend = 0;
  private lastRawCursorX = 0;
  private lastRawCursorY = 0;
  private cursorActiveTimer = 0;

  // Bipedal locomotion kinematics
  private posX = 0;
  private posZ = 0;
  private heading = 0; // 0 faces +Z toward camera
  private currentSpeed = 0;
  private walkBlend = 0;
  private stridePhase = 0;

  // Steering waypoints for roam / click-walk
  private targetX = 0;
  private targetZ = 0;
  private hasUserWaypoint = false;
  private roamPauseTimer = 1.0;
  private roamIndex = 0;

  // Second-order spring kinematics for click / greet bounce & cheerful wave
  private bouncePos = 0;
  private bounceVel = 0;
  private excitedEnergy = 0;
  private spinImpulse = 0;
  private spinVel = 0;
  private baseRootY = 0;

  public hasSkeleton = false;

  constructor(rootGroup: THREE.Group, model: THREE.Object3D, baseRootY: number) {
    this.rootGroup = rootGroup;
    this.baseRootY = baseRootY;

    rootGroup.updateMatrixWorld(true);
    rootGroup.getWorldQuaternion(_pivotWorldQuatInv).invert();

    const bind = (name: string): BoneBinding | null => {
      const obj = model.getObjectByName(name);
      if (!obj || !obj.parent) return null;
      const parentWorldQuat = new THREE.Quaternion();
      obj.parent.getWorldQuaternion(parentWorldQuat);
      const restParentPivotQuat = _pivotWorldQuatInv.clone().multiply(parentWorldQuat);
      return {
        bone: obj,
        restQuat: obj.quaternion.clone(),
        restParentPivotQuat,
        restParentPivotQuatInv: restParentPivotQuat.clone().invert(),
      };
    };

    // Standard Meshy / Mixamo humanoid armature bindings
    this.hips = bind('mixamorigHips');
    this.spine = bind('mixamorigSpine');
    this.spine1 = bind('mixamorigSpine1');
    this.spine2 = bind('mixamorigSpine2');
    this.neck = bind('mixamorigNeck');
    this.head = bind('mixamorigHead');

    this.leftShoulder = bind('mixamorigLeftShoulder');
    this.leftArm = bind('mixamorigLeftArm');
    this.leftForeArm = bind('mixamorigLeftForeArm');
    this.leftHand = bind('mixamorigLeftHand');

    this.rightShoulder = bind('mixamorigRightShoulder');
    this.rightArm = bind('mixamorigRightArm');
    this.rightForeArm = bind('mixamorigRightForeArm');
    this.rightHand = bind('mixamorigRightHand');

    // Proximal & middle finger joints for cute rounded koala paw curl
    const leftFingerNames = [
      'mixamorigLeftHandIndex1',
      'mixamorigLeftHandIndex2',
      'mixamorigLeftHandMiddle1',
      'mixamorigLeftHandMiddle2',
      'mixamorigLeftHandRing1',
      'mixamorigLeftHandRing2',
      'mixamorigLeftHandPinky1',
      'mixamorigLeftHandPinky2',
    ];
    for (const name of leftFingerNames) {
      const b = bind(name);
      if (b) this.leftFingers.push(b);
    }

    const rightFingerNames = [
      'mixamorigRightHandIndex1',
      'mixamorigRightHandIndex2',
      'mixamorigRightHandMiddle1',
      'mixamorigRightHandMiddle2',
      'mixamorigRightHandRing1',
      'mixamorigRightHandRing2',
      'mixamorigRightHandPinky1',
      'mixamorigRightHandPinky2',
    ];
    for (const name of rightFingerNames) {
      const b = bind(name);
      if (b) this.rightFingers.push(b);
    }

    this.leftUpLeg = bind('mixamorigLeftUpLeg');
    this.leftLeg = bind('mixamorigLeftLeg');
    this.leftFoot = bind('mixamorigLeftFoot');
    this.leftToe = bind('mixamorigLeftToeBase');

    this.rightUpLeg = bind('mixamorigRightUpLeg');
    this.rightLeg = bind('mixamorigRightLeg');
    this.rightFoot = bind('mixamorigRightFoot');
    this.rightToe = bind('mixamorigRightToeBase');

    this.hasSkeleton = Boolean(this.hips || this.head || this.spine);
  }

  public setWalkTarget(worldX: number, worldZ: number): void {
    const dist = Math.hypot(worldX, worldZ);
    if (dist > MAX_WALK_RADIUS) {
      const scale = MAX_WALK_RADIUS / dist;
      this.targetX = worldX * scale;
      this.targetZ = worldZ * scale;
    } else {
      this.targetX = worldX;
      this.targetZ = worldZ;
    }
    this.hasUserWaypoint = true;
    this.roamPauseTimer = 0;
  }

  public triggerGreet(strong = true): void {
    this.bounceVel = strong ? 2.9 : 1.9;
    this.excitedEnergy = 1.0;
    this.spinVel = strong ? 2.2 : 1.4;
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.8);
  }

  public resetPose(): void {
    this.smoothCursorX = 0;
    this.smoothCursorY = 0;
    this.smoothWorldCursorX = 0;
    this.smoothWorldCursorY = 1.1;
    this.smoothWorldCursorZ = 0.55;
    this.reachBlendL = 0;
    this.reachBlendR = 0;
    this.airHopBlend = 0;
    this.cursorActiveTimer = 0;
    this.excitedEnergy = 0;
    this.bouncePos = 0;
    this.bounceVel = 0;
    this.spinImpulse = 0;
    this.spinVel = 0;
    this.targetX = 0;
    this.targetZ = 0;
    this.hasUserWaypoint = false;
    this.roamPauseTimer = 0.5;
  }

  private pickNextRoamWaypoint(): void {
    const patterns: Array<[number, number]> = [
      [0.92, 0.38],
      [-0.84, 0.62],
      [0.32, -0.54],
      [1.02, -0.22],
      [-0.92, -0.18],
      [0.04, 0.56],
    ];
    this.roamIndex = (this.roamIndex + 1) % patterns.length;
    const [bx, bz] = patterns[this.roamIndex];
    const jitterX = (Math.random() - 0.5) * 0.32;
    const jitterZ = (Math.random() - 0.5) * 0.32;
    let nx = bx + jitterX;
    let nz = bz + jitterZ;
    const d = Math.hypot(nx, nz);
    if (d > ROAM_RADIUS) {
      nx = (nx / d) * ROAM_RADIUS;
      nz = (nz / d) * ROAM_RADIUS;
    }
    this.targetX = nx;
    this.targetZ = nz;
    this.hasUserWaypoint = false;
  }

  public update(
    dt: number,
    elapsed: number,
    targetCursorX: number,
    targetCursorY: number,
    cursorWorldX: number,
    cursorWorldY: number,
    cursorWorldZ: number,
    hasActiveCursor: boolean,
    hovering: boolean,
    interactionMode: InteractionMode,
    movementMode: MovementMode,
    reducedMotion: boolean,
  ): RigUpdateOutput {
    const safeDt = Math.min(dt, 0.05);
    const motionScale = reducedMotion ? 0.25 : 1.0;

    // 1. Damped screen & full-3D cursor tracking (works near the floor AND high in the air)
    const activeTargetX = interactionMode === 'orbit' ? targetCursorX * 0.25 : targetCursorX;
    const activeTargetY = interactionMode === 'orbit' ? targetCursorY * 0.2 : targetCursorY;
    const cursorLambda = 7.5;
    this.smoothCursorX = THREE.MathUtils.damp(this.smoothCursorX, activeTargetX, cursorLambda, safeDt);
    this.smoothCursorY = THREE.MathUtils.damp(this.smoothCursorY, activeTargetY, cursorLambda, safeDt);
    if (hasActiveCursor) {
      this.smoothWorldCursorX = THREE.MathUtils.damp(this.smoothWorldCursorX, cursorWorldX, 9.5, safeDt);
      this.smoothWorldCursorY = THREE.MathUtils.damp(this.smoothWorldCursorY, cursorWorldY, 9.5, safeDt);
      this.smoothWorldCursorZ = THREE.MathUtils.damp(this.smoothWorldCursorZ, cursorWorldZ, 9.5, safeDt);
    }
    this.hoverBlend = THREE.MathUtils.damp(this.hoverBlend, hovering ? 1 : 0, 6.0, safeDt);
    this.excitedEnergy = THREE.MathUtils.damp(this.excitedEnergy, 0, 1.55, safeDt);

    // 2. Second-order spring kinematics for greet hop
    const force = -135 * this.bouncePos - 12.5 * this.bounceVel;
    this.bounceVel += force * safeDt;
    this.bouncePos += this.bounceVel * safeDt;

    const spinForce = -48 * this.spinImpulse - 8.5 * this.spinVel;
    this.spinVel += spinForce * safeDt;
    this.spinImpulse += this.spinVel * safeDt;

    // 3. Steering & Bipedal Locomotion
    let desiredSpeed = 0;
    const maxSpeed = movementMode === 'chase' ? 1.48 : 0.96;

    const toCursorX = this.smoothWorldCursorX - this.posX;
    const toCursorZ = this.smoothWorldCursorZ - this.posZ;
    const horizDistToCursor = Math.hypot(toCursorX, toCursorZ);

    if (movementMode === 'seated') {
      this.targetX = 0;
      this.targetZ = 0;
      const dx = -this.posX;
      const dz = -this.posZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05) {
        const desiredHeading = Math.atan2(dx, dz);
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-6.5 * safeDt)),
        );
        const alignment = Math.max(0.15, Math.cos(angleErr));
        desiredSpeed = Math.min(maxSpeed, dist * 2.0) * alignment;
      } else {
        const faceHeading = hasActiveCursor
          ? THREE.MathUtils.clamp(Math.atan2(toCursorX, Math.max(0.4, toCursorZ)), -0.75, 0.75)
          : 0;
        const angleErr = normalizeAngle(faceHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-5.0 * safeDt)),
        );
        this.posX = THREE.MathUtils.damp(this.posX, 0, 6, safeDt);
        this.posZ = THREE.MathUtils.damp(this.posZ, 0, 6, safeDt);
        desiredSpeed = 0;
      }
    } else if (movementMode === 'chase') {
      if (hasActiveCursor) {
        const distFromCenter = Math.hypot(this.smoothWorldCursorX, this.smoothWorldCursorZ);
        if (distFromCenter > MAX_WALK_RADIUS) {
          const s = MAX_WALK_RADIUS / distFromCenter;
          this.targetX = this.smoothWorldCursorX * s;
          this.targetZ = this.smoothWorldCursorZ * s;
        } else {
          this.targetX = this.smoothWorldCursorX;
          this.targetZ = this.smoothWorldCursorZ;
        }
      }

      const dx = this.targetX - this.posX;
      const dz = this.targetZ - this.posZ;
      const dist = Math.hypot(dx, dz);
      const stopDist = this.smoothWorldCursorY > 1.48 ? 0.36 : 0.46;

      if (hasActiveCursor && dist > stopDist && this.excitedEnergy < 0.45) {
        const desiredHeading = Math.atan2(dx, dz);
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-8.5 * safeDt)),
        );
        const alignment = Math.max(0.18, Math.cos(angleErr));
        desiredSpeed = Math.min(maxSpeed, (dist - stopDist + 0.14) * 2.4) * alignment;
      } else {
        const faceHeading =
          hasActiveCursor && horizDistToCursor > 0.12
            ? Math.atan2(toCursorX, toCursorZ)
            : Math.atan2(
                this.smoothCursorX * 0.8 - this.posX * 0.25,
                2.8 - this.posZ * 0.2,
              );
        const angleErr = normalizeAngle(faceHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-6.0 * safeDt)),
        );
        desiredSpeed = 0;
      }
    } else {
      const dx = this.targetX - this.posX;
      const dz = this.targetZ - this.posZ;
      const dist = Math.hypot(dx, dz);

      if (this.roamPauseTimer > 0 && !this.hasUserWaypoint) {
        this.roamPauseTimer -= safeDt;
        const viewerHeading = hasActiveCursor
          ? Math.atan2(toCursorX, Math.max(0.35, toCursorZ))
          : Math.atan2(-this.posX * 0.3, 3.4 - this.posZ);
        const angleErr = normalizeAngle(viewerHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-3.5 * safeDt)),
        );
        desiredSpeed = 0;

        if (this.roamPauseTimer <= 0) {
          this.pickNextRoamWaypoint();
        }
      } else if (dist > 0.12 && this.excitedEnergy < 0.45) {
        const desiredHeading = Math.atan2(dx, dz);
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-5.8 * safeDt)),
        );
        const alignment = Math.max(0.1, Math.cos(angleErr));
        desiredSpeed = Math.min(maxSpeed, dist * 1.7 + 0.18) * alignment;
      } else {
        this.hasUserWaypoint = false;
        this.roamPauseTimer = 1.6 + Math.random() * 1.5;
        desiredSpeed = 0;
      }
    }

    if (reducedMotion) {
      desiredSpeed *= 0.45;
    }

    this.currentSpeed = THREE.MathUtils.damp(this.currentSpeed, desiredSpeed, 6.8, safeDt);
    this.posX += Math.sin(this.heading) * this.currentSpeed * safeDt;
    this.posZ += Math.cos(this.heading) * this.currentSpeed * safeDt;

    const radialDist = Math.hypot(this.posX, this.posZ);
    if (radialDist > MAX_WALK_RADIUS) {
      this.posX = (this.posX / radialDist) * MAX_WALK_RADIUS;
      this.posZ = (this.posZ / radialDist) * MAX_WALK_RADIUS;
    }

    const speedRatio = THREE.MathUtils.clamp(this.currentSpeed / 0.9, 0, 1.35);
    this.walkBlend = THREE.MathUtils.damp(
      this.walkBlend,
      Math.min(1, speedRatio),
      8.0,
      safeDt,
    );

    const strideFreq = 7.4;
    this.stridePhase += this.currentSpeed * strideFreq * safeDt;

    // 4. 3D Cursor-Catching Geometry (Character-Local: +Z forward, +Y up, +X character-left)
    const relWorldX = this.smoothWorldCursorX - this.posX;
    const relWorldZ = this.smoothWorldCursorZ - this.posZ;
    const relWorldY = this.smoothWorldCursorY - SHOULDER_HEIGHT;

    const cosH = Math.cos(this.heading);
    const sinH = Math.sin(this.heading);
    const localForward = relWorldX * sinH + relWorldZ * cosH;
    const localLeft = relWorldX * cosH - relWorldZ * sinH;
    const dist3D = Math.hypot(relWorldX, relWorldY, relWorldZ);

    const forwardClamped = Math.max(0.36, localForward);
    const aimElev = THREE.MathUtils.clamp(
      Math.atan2(relWorldY + 0.06, Math.hypot(forwardClamped, localLeft * 0.45)),
      -0.46,
      1.04,
    );
    const aimLat = THREE.MathUtils.clamp(
      Math.atan2(localLeft, forwardClamped),
      -0.78,
      0.78,
    );

    // Detect whether user is actively moving the cursor; when standing idle, let hands rest naturally!
    if (hasActiveCursor) {
      const cursorDelta = Math.hypot(
        targetCursorX - this.lastRawCursorX,
        targetCursorY - this.lastRawCursorY,
      );
      if (cursorDelta > 0.008) {
        this.cursorActiveTimer = 1.15;
      } else {
        this.cursorActiveTimer = Math.max(0, this.cursorActiveTimer - safeDt);
      }
      this.lastRawCursorX = targetCursorX;
      this.lastRawCursorY = targetCursorY;
    } else {
      this.cursorActiveTimer = 0;
    }

    // Per-arm reach weights:
    // - In Stand ('seated') mode: ALWAYS let hands rest peacefully down at his sides!
    // - In Chase / Roam: reach out playfully while actively chasing or cursor is moving,
    //   and relax hands back to rest as soon as he stands still!
    const isOrbit = interactionMode === 'orbit';
    const isActivelyChasing =
      movementMode === 'chase' && (this.walkBlend > 0.1 || this.cursorActiveTimer > 0);
    const isCloseRoamPlay =
      movementMode === 'roam' && this.cursorActiveTimer > 0 && dist3D < 1.25;

    const baseWantReach =
      movementMode !== 'seated' &&
      hasActiveCursor &&
      !isOrbit &&
      this.excitedEnergy < 0.35 &&
      (isActivelyChasing || isCloseRoamPlay)
        ? 1.0
        : 0;

    // Left arm (+X) leads when aimLat >= -0.15; gently eases back if cursor is far to his Right
    const leftSideWeight = 1.0 - smoothstep(-0.18, -0.68, aimLat) * 0.55;
    // Right arm (-X) leads when aimLat <= +0.15; gently eases back if cursor is far to his Left
    const rightSideWeight = 1.0 - smoothstep(0.18, 0.68, aimLat) * 0.55;

    this.reachBlendL = THREE.MathUtils.damp(this.reachBlendL, baseWantReach * leftSideWeight, 6.2, safeDt);
    this.reachBlendR = THREE.MathUtils.damp(this.reachBlendR, baseWantReach * rightSideWeight, 6.2, safeDt);

    const isCursorHighInAir =
      hasActiveCursor &&
      !isOrbit &&
      movementMode === 'chase' &&
      this.cursorActiveTimer > 0 &&
      this.smoothWorldCursorY > 1.46 &&
      horizDistToCursor < 1.35 &&
      this.excitedEnergy < 0.3;
    this.airHopBlend = THREE.MathUtils.damp(
      this.airHopBlend,
      isCursorHighInAir ? 1 : 0,
      5.5,
      safeDt,
    );

    // 5. Procedural Mixamo Bipedal Gait, Anti-Overlap Dual-Hand Catching & Expressive Gaze
    const w = this.walkBlend * motionScale;
    const reachL = this.reachBlendL * motionScale;
    const reachR = this.reachBlendR * motionScale;
    const maxReach = Math.max(reachL, reachR);

    const phaseL = this.stridePhase;
    const phaseR = this.stridePhase + Math.PI;
    const sinL = Math.sin(phaseL);
    const cosL = Math.cos(phaseL);
    const sinR = Math.sin(phaseR);
    const cosR = Math.cos(phaseR);
    const liftL = Math.max(0, cosL);
    const liftR = Math.max(0, cosR);

    const stepBob = Math.abs(Math.sin(phaseL)) * 0.062 * w;
    const airHopWave = Math.pow(Math.max(0, Math.sin(elapsed * 5.6)), 2.2);
    const airHopLift = this.airHopBlend * airHopWave * 0.14 * motionScale;

    const hipRoll = -sinL * 0.068 * w;
    const hipTwist = -sinL * 0.095 * w;

    const breath = Math.sin(elapsed * 2.1) * 0.02 * motionScale * (1 - w * 0.45);
    const idleSway = Math.sin(elapsed * 0.95) * 0.018 * motionScale * (1 - w) * (1 - maxReach);

    const fallbackYaw = normalizeAngle(this.smoothCursorX * 0.52 - this.heading * 0.55);
    const rawLookYaw = hasActiveCursor && !isOrbit ? aimLat * 0.92 : fallbackYaw;
    const totalLookYaw = THREE.MathUtils.clamp(
      rawLookYaw * (1 - w * 0.15) + idleSway,
      -0.76,
      0.76,
    );

    const cursorPitch =
      hasActiveCursor && !isOrbit
        ? -aimElev * 0.6
        : -this.smoothCursorY * 0.28;
    const totalLookPitch = THREE.MathUtils.clamp(
      cursorPitch - this.hoverBlend * 0.05 - this.excitedEnergy * 0.1,
      -0.6,
      0.42,
    );

    const headCock = THREE.MathUtils.clamp(
      -aimLat * 0.15 * maxReach +
        -this.smoothCursorX * 0.08 * (1 - maxReach) +
        this.hoverBlend * 0.05 +
        Math.sin(elapsed * 1.4) * 0.016 * motionScale +
        this.excitedEnergy * 0.14 * Math.sin(elapsed * 10),
      -0.26,
      0.26,
    );

    const reachSpinePitch = maxReach * THREE.MathUtils.clamp(0.09 - aimElev * 0.16, -0.16, 0.18);

    if (this.hasSkeleton) {
      // Core spine & pelvis kinematics
      applyCharacterDelta(
        this.hips,
        0.04 * w + reachSpinePitch * 0.25 + Math.cos(phaseL * 2) * 0.024 * w,
        hipTwist,
        hipRoll,
      );
      applyCharacterDelta(
        this.spine,
        breath * 0.7 + 0.03 * w + reachSpinePitch * 0.45,
        totalLookYaw * 0.14 - hipTwist * 0.45,
        -hipRoll * 0.4,
      );
      applyCharacterDelta(
        this.spine1,
        totalLookPitch * 0.14 + breath * 0.9 + reachSpinePitch * 0.5,
        totalLookYaw * 0.18 - hipTwist * 0.45,
        -hipRoll * 0.35,
      );
      applyCharacterDelta(
        this.spine2,
        totalLookPitch * 0.2 + breath * 0.7 + reachSpinePitch * 0.4,
        totalLookYaw * 0.22 - hipTwist * 0.35,
        -hipRoll * 0.25,
      );
      applyCharacterDelta(
        this.neck,
        totalLookPitch * 0.34,
        totalLookYaw * 0.3,
        headCock * 0.35,
      );
      applyCharacterDelta(
        this.head,
        totalLookPitch * 0.46 - Math.cos(phaseL * 2) * 0.028 * w,
        totalLookYaw * 0.46,
        headCock * 0.65 - hipRoll * 0.45,
      );

      // --- ARMS WITH EXACT PRONATED STANDING POSE & FACE-CLEAR REACHING ('ZYX' ORDER) ---
      // In tia-meshy.glb rest pose, palms face +Z (forward) and furry backs face -Z (backward).
      // Applying 'ZYX' (Rx axial pronation first, then Ry yaw, then Rz elevation) smoothly across
      // Arm -> ForeArm -> Hand places his standing hands straight down beside his hips
      // (Hand [±0.255, 0.247], Fingers [0, -1, 0], Thumb inward toward belly, furry blue back outward/forward!)
      const armBreath = Math.sin(elapsed * 2.1 - 0.5) * 0.018 * motionScale;
      const hoverLift = this.hoverBlend * 0.03 * motionScale * (movementMode === 'seated' ? 0 : 1);

      const closeBoost = THREE.MathUtils.clamp(1.35 - dist3D * 0.55, 0.35, 1.0);
      const grabPhase = elapsed * 6.8;
      const grabL = Math.sin(grabPhase) * closeBoost;
      const grabR = Math.sin(grabPhase + Math.PI) * closeBoost;
      const hopReachBoost = this.airHopBlend * airHopWave * 0.08;

      // === LEFT ARM (+X side) ===
      const leftWalkSwingY = -sinR * 0.28 * w;
      const leftElev = THREE.MathUtils.clamp(
        aimElev * 0.45 + 0.04 + grabL * 0.1 + hopReachBoost,
        -0.34,
        0.36, // raises cleanly up beside his cheeks (Hand X >= 0.31, Y <= 0.515) without touching face!
      );
      const leftHeightClear = smoothstep(0.0, 0.36, leftElev) * 0.16;
      const leftReachYaw = THREE.MathUtils.clamp(
        -0.12 + Math.max(0, aimLat) * 0.24 + leftHeightClear + grabL * 0.04,
        -0.16,
        0.18,
      );

      const lShoulderZ = THREE.MathUtils.lerp(
        -0.06 + armBreath * 0.2 + this.excitedEnergy * 0.06,
        THREE.MathUtils.clamp(leftElev * 0.16, -0.04, 0.1),
        reachL,
      );

      // Standing (reach=0) preserved EXACTLY as approved: arm=[1.00, -0.21, -0.65], fore=[1.00, 0.06, 0], hand=[0.56, -0.50, 0]
      // Raised (reach=1): unwinds Rx -> 0 so open grey palm pad faces forward (+Z) & fingers splay upward-outward!
      const lArmRx = THREE.MathUtils.lerp(1.0, 0.0, reachL);
      const lArmRy = THREE.MathUtils.lerp(-0.21 + leftWalkSwingY, leftReachYaw, reachL);
      const lArmRz = THREE.MathUtils.lerp(
        -0.65 + armBreath + hoverLift + this.excitedEnergy * 0.1,
        leftElev,
        reachL,
      );

      const lForeRx = THREE.MathUtils.lerp(1.0, 0.0, reachL);
      const lForeRy = THREE.MathUtils.lerp(
        0.06 - Math.max(0, sinR) * 0.12 * w,
        0.24 - Math.max(0, -grabL) * 0.08,
        reachL,
      );
      const lForeRz = THREE.MathUtils.lerp(0.0, 0.28 + grabL * 0.08, reachL);

      const lHandRx = THREE.MathUtils.lerp(0.56, 0.0, reachL);
      const lHandRy = THREE.MathUtils.lerp(-0.5, 0.05 - Math.max(0, -grabL) * 0.08, reachL);
      const lHandRz = THREE.MathUtils.lerp(0.0, 0.13 + grabL * 0.07, reachL);

      applyCharacterDelta(this.leftShoulder, 0, 0, lShoulderZ, 'ZYX');
      applyCharacterDelta(this.leftArm, lArmRx, lArmRy, lArmRz, 'ZYX');
      applyCharacterDelta(this.leftForeArm, lForeRx, lForeRy, lForeRz, 'ZYX');
      applyCharacterDelta(this.leftHand, lHandRx, lHandRy, lHandRz, 'ZYX');

      // Softly curled fingers at rest -> cute open splayed paws when raised (gentle playful flex on grab beat)
      const lFingerCurl = THREE.MathUtils.lerp(0.28, 0.04 + Math.max(0, -grabL) * 0.24, reachL);
      for (let i = 0; i < this.leftFingers.length; i++) {
        applyCharacterDelta(this.leftFingers[i], 0, -lFingerCurl, 0, 'ZYX');
      }

      // === RIGHT ARM (-X side, exact YZ-plane mirror: Rx same sign, Ry & Rz flipped!) ===
      const wave = THREE.MathUtils.clamp(this.excitedEnergy * 1.35, 0, 1) * motionScale;
      const rightReach = reachR * (1 - wave);
      const waveFlutter = wave * Math.sin(elapsed * 15) * 0.24;
      const rightWalkSwingY = sinL * 0.28 * w * (1 - wave);

      const rightElev = THREE.MathUtils.clamp(
        aimElev * 0.45 + 0.04 + grabR * 0.1 + hopReachBoost,
        -0.34,
        0.36,
      );
      const rightHeightClear = smoothstep(0.0, 0.36, rightElev) * 0.16;
      const rightReachYaw = THREE.MathUtils.clamp(
        0.12 + Math.min(0, aimLat) * 0.24 - rightHeightClear + grabR * 0.04,
        -0.18,
        0.16,
      );

      const baseRightShoulderZ = THREE.MathUtils.lerp(0.06 - armBreath * 0.2, -0.08, wave);
      const rShoulderZ = THREE.MathUtils.lerp(
        baseRightShoulderZ,
        THREE.MathUtils.clamp(-rightElev * 0.16, -0.1, 0.04),
        rightReach,
      );

      // Standing (reach=0, wave=0) preserved EXACTLY as approved;
      // Raised (reach=1) & Wave (wave=1): open forward-facing palm pad with upward-outward fingers!
      const rArmRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach);
      const rArmRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.21 + rightWalkSwingY, -0.06, wave),
        rightReachYaw,
        rightReach,
      );
      const rArmRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.65 - armBreath - hoverLift, -0.32, wave),
        -rightElev,
        rightReach,
      );

      const rForeRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach);
      const rForeRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(-0.06 + Math.max(0, sinL) * 0.12 * w, -0.22, wave),
        -0.24 + Math.max(0, -grabR) * 0.08,
        rightReach,
      );
      const rForeRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, -0.28 + waveFlutter, wave),
        -0.28 - grabR * 0.08,
        rightReach,
      );

      const rHandRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.56, 0.0, wave), 0.0, rightReach);
      const rHandRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.5, -0.05, wave),
        -0.05 + Math.max(0, -grabR) * 0.08,
        rightReach,
      );
      const rHandRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, -0.14 + waveFlutter * 0.45, wave),
        -0.13 - grabR * 0.07,
        rightReach,
      );

      applyCharacterDelta(this.rightShoulder, 0, 0, rShoulderZ, 'ZYX');
      applyCharacterDelta(this.rightArm, rArmRx, rArmRy, rArmRz, 'ZYX');
      applyCharacterDelta(this.rightForeArm, rForeRx, rForeRy, rForeRz, 'ZYX');
      applyCharacterDelta(this.rightHand, rHandRx, rHandRy, rHandRz, 'ZYX');

      const rFingerCurl = THREE.MathUtils.lerp(
        0.28 * (1 - wave),
        0.04 + Math.max(0, -grabR) * 0.24,
        rightReach,
      );
      for (let i = 0; i < this.rightFingers.length; i++) {
        applyCharacterDelta(this.rightFingers[i], 0, rFingerCurl, 0, 'ZYX');
      }

      // --- BIPEDAL 2-LEG WALK CYCLE + AIR-HOP KNEE TUCK ---
      const hopTuck = this.airHopBlend * airHopWave * 0.34 * motionScale;

      const lThighPitch = -sinL * 0.48 * w - hopTuck * 0.65;
      const lKneePitch = liftL * 0.72 * w + 0.06 * w + hopTuck * 1.1;
      const lFootPitch = -liftL * 0.28 * w + Math.max(0, -sinL) * 0.16 * w + hopTuck * 0.35;
      applyCharacterDelta(this.leftUpLeg, lThighPitch, 0.04, -hipRoll * 0.65);
      applyCharacterDelta(this.leftLeg, lKneePitch, 0, 0);
      applyCharacterDelta(this.leftFoot, lFootPitch, 0, 0);
      applyCharacterDelta(this.leftToe, Math.max(0, -sinL) * 0.22 * w, 0, 0);

      const rThighPitch = -sinR * 0.48 * w - hopTuck * 0.65;
      const rKneePitch = liftR * 0.72 * w + 0.06 * w + hopTuck * 1.1;
      const rFootPitch = -liftR * 0.28 * w + Math.max(0, -sinR) * 0.16 * w + hopTuck * 0.35;
      applyCharacterDelta(this.rightUpLeg, rThighPitch, -0.04, -hipRoll * 0.65);
      applyCharacterDelta(this.rightLeg, rKneePitch, 0, 0);
      applyCharacterDelta(this.rightFoot, rFootPitch, 0, 0);
      applyCharacterDelta(this.rightToe, Math.max(0, -sinR) * 0.22 * w, 0, 0);
    }

    // 6. Apply World Position, Heading, Step/Air-Hop Bounce & Squash-Stretch
    const idleYawOffset =
      movementMode === 'seated' && !hasActiveCursor
        ? this.smoothCursorX * 0.09
        : 0;

    this.rootGroup.position.x = this.posX;
    this.rootGroup.position.z = this.posZ;
    this.rootGroup.rotation.y = this.heading + idleYawOffset + this.spinImpulse * 0.28;
    this.rootGroup.rotation.x = 0.035 * w + reachSpinePitch * 0.12;
    this.rootGroup.rotation.z = hipRoll * 0.35;

    const liftY =
      Math.max(0, this.bouncePos * 0.16) +
      stepBob +
      airHopLift +
      this.hoverBlend * 0.012 * motionScale;
    this.rootGroup.position.y = this.baseRootY + liftY;

    const stretch =
      1 + (this.bouncePos * 0.04 + stepBob * 0.3 + airHopLift * 0.35) * motionScale;
    const squash = 1 / Math.sqrt(Math.max(0.86, stretch));
    this.rootGroup.scale.set(squash, stretch, squash);

    return {
      excited: this.excitedEnergy,
      hoverBlend: this.hoverBlend,
      walkBlend: this.walkBlend,
      worldX: this.posX,
      worldZ: this.posZ,
      liftY,
      heading: this.heading,
    };
  }
}
