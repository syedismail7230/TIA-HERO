import * as THREE from 'three';
import type {
  FaceExpressionState,
  InteractionMode,
  MovementMode,
} from '../types/hero';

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
  expression: FaceExpressionState;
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
const SHOULDER_HEIGHT = 0.90;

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

  // Smoothly damped cursor, 3D chase target, aim & per-arm hand-reach states
  private smoothCursorX = 0;
  private smoothCursorY = 0;
  private smoothWorldCursorX = 0;
  private smoothWorldCursorY = 1.0;
  private smoothWorldCursorZ = 0.55;
  private smoothAimElev = 0;
  private smoothAimLat = 0;
  private smoothLookYaw = 0;
  private smoothLookPitch = 0;
  private smoothHeadCock = 0;
  private smoothSpinePitch = 0;
  private reachBlendL = 0;
  private reachBlendR = 0;
  private grabPhase = 0;
  private hopPhase = 0;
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
  private isChasingMove = false;

  // Steering waypoints for roam / click-walk
  private targetX = 0;
  private targetZ = 0;
  private hasUserWaypoint = false;
  private roamPauseTimer = 1.0;
  private roamIndex = 0;

  // Cushioned second-order spring kinematics for click / greet bounce & cheerful wave
  private bouncePos = 0;
  private bounceVel = 0;
  private excitedEnergy = 0;
  private hiWaveTimer = 0;
  private hiWaveBlend = 0;
  private hiWavePhase = 0;
  private spinImpulse = 0;
  private spinVel = 0;
  private baseRootY = 0;

  // Live facial expression state (spontaneous blinks, gaze tracking, expressive brows & smile)
  private blinkTimer = 1.9;
  private blinkPhase = 0; // 0 = open, >0 = active blink cycle (0..1)
  private doubleBlinkPending = false;
  private smoothEyeLookX = 0;
  private smoothEyeLookY = 0;
  private smoothBrowRaise = 0.08;
  private smoothBrowTilt = 0;
  private smoothSmile = 0.55;
  private smoothMouthOpen = 0.42;
  private smoothHappySquint = 0;
  private readonly expressionOut: FaceExpressionState = {
    blink: 0,
    happySquint: 0,
    eyeLookX: 0,
    eyeLookY: 0,
    browRaise: 0.08,
    browTilt: 0,
    smile: 0.55,
    mouthOpen: 0.42,
  };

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

  public triggerHiWave(withBounce = true): void {
    this.hiWaveTimer = 2.25;
    this.hiWavePhase = 0;
    if (withBounce) {
      this.bounceVel = Math.max(this.bounceVel, 1.55);
    }
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 2.35);
  }

  public triggerGreet(strong = true): void {
    this.bounceVel = strong ? 2.85 : 1.9;
    this.excitedEnergy = 1.0;
    this.spinVel = strong ? 1.95 : 1.25;
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.2);
  }

  public resetPose(): void {
    this.smoothCursorX = 0;
    this.smoothCursorY = 0;
    this.smoothWorldCursorX = 0;
    this.smoothWorldCursorY = 1.0;
    this.smoothWorldCursorZ = 0.55;
    this.smoothAimElev = 0;
    this.smoothAimLat = 0;
    this.smoothLookYaw = 0;
    this.smoothLookPitch = 0;
    this.smoothHeadCock = 0;
    this.smoothSpinePitch = 0;
    this.reachBlendL = 0;
    this.reachBlendR = 0;
    this.grabPhase = 0;
    this.hopPhase = 0;
    this.airHopBlend = 0;
    this.cursorActiveTimer = 0;
    this.excitedEnergy = 0;
    this.hiWaveTimer = 0;
    this.hiWaveBlend = 0;
    this.hiWavePhase = 0;
    this.bouncePos = 0;
    this.bounceVel = 0;
    this.spinImpulse = 0;
    this.spinVel = 0;
    this.blinkTimer = 1.8;
    this.blinkPhase = 0;
    this.doubleBlinkPending = false;
    this.smoothEyeLookX = 0;
    this.smoothEyeLookY = 0;
    this.smoothBrowRaise = 0.08;
    this.smoothBrowTilt = 0;
    this.smoothSmile = 0.55;
    this.smoothMouthOpen = 0.42;
    this.smoothHappySquint = 0;
    this.targetX = 0;
    this.targetZ = 0;
    this.hasUserWaypoint = false;
    this.isChasingMove = false;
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

    // 1. Snappy yet silky-smooth screen & full-3D cursor tracking (minimal phase lag)
    const activeTargetX = interactionMode === 'orbit' ? targetCursorX * 0.25 : targetCursorX;
    const activeTargetY = interactionMode === 'orbit' ? targetCursorY * 0.2 : targetCursorY;
    const cursorLambda = 14.0;
    this.smoothCursorX = THREE.MathUtils.damp(this.smoothCursorX, activeTargetX, cursorLambda, safeDt);
    this.smoothCursorY = THREE.MathUtils.damp(this.smoothCursorY, activeTargetY, cursorLambda, safeDt);
    if (hasActiveCursor) {
      this.smoothWorldCursorX = THREE.MathUtils.damp(this.smoothWorldCursorX, cursorWorldX, 15.0, safeDt);
      this.smoothWorldCursorY = THREE.MathUtils.damp(this.smoothWorldCursorY, cursorWorldY, 15.0, safeDt);
      this.smoothWorldCursorZ = THREE.MathUtils.damp(this.smoothWorldCursorZ, cursorWorldZ, 15.0, safeDt);
    }
    this.hoverBlend = THREE.MathUtils.damp(this.hoverBlend, hovering ? 1 : 0, 9.0, safeDt);
    this.excitedEnergy = THREE.MathUtils.damp(this.excitedEnergy, 0, 1.9, safeDt);

    // Dedicated smooth "Hi!" wave timer & continuous side-to-side wave phase
    if (this.hiWaveTimer > 0) {
      this.hiWaveTimer = Math.max(0, this.hiWaveTimer - safeDt);
    }
    const wantHiWave = this.hiWaveTimer > 0 ? 1 : 0;
    this.hiWaveBlend = THREE.MathUtils.damp(
      this.hiWaveBlend,
      wantHiWave,
      wantHiWave ? 9.5 : 5.8,
      safeDt,
    );
    if (this.hiWaveBlend > 0.01) {
      this.hiWavePhase += safeDt * 9.8;
    } else {
      this.hiWavePhase = 0;
    }

    // 2. Buoyant second-order spring kinematics for greet hop
    const force = -135 * this.bouncePos - 15.5 * this.bounceVel;
    this.bounceVel += force * safeDt;
    this.bouncePos += this.bounceVel * safeDt;

    const spinForce = -52 * this.spinImpulse - 9.8 * this.spinVel;
    this.spinVel += spinForce * safeDt;
    this.spinImpulse += this.spinVel * safeDt;

    // 3. Lively, Fluid Steering & Bipedal Locomotion (brisk speed, smooth deceleration, zero abrupt flips)
    let desiredSpeed = 0;
    const maxSpeed = movementMode === 'chase' ? 2.25 : 1.35;

    const toCursorX = this.smoothWorldCursorX - this.posX;
    const toCursorZ = this.smoothWorldCursorZ - this.posZ;
    const horizDistToCursor = Math.hypot(toCursorX, toCursorZ);

    if (movementMode === 'seated') {
      this.targetX = 0;
      this.targetZ = 0;
      const dx = -this.posX;
      const dz = -this.posZ;
      const dist = Math.hypot(dx, dz);
      const returnFactor = smoothstep(0.03, 0.22, dist);
      if (returnFactor > 0.01) {
        const desiredHeading = Math.atan2(dx, dz);
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-9.0 * safeDt)),
        );
        const alignment = Math.max(0.25, Math.cos(angleErr));
        desiredSpeed = Math.min(maxSpeed, dist * 2.6) * alignment * returnFactor;
      } else {
        const faceHeading = hasActiveCursor
          ? THREE.MathUtils.clamp(Math.atan2(toCursorX, Math.max(0.55, toCursorZ)), -0.7, 0.7)
          : 0;
        const angleErr = normalizeAngle(faceHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-8.5 * safeDt)),
        );
        this.posX = THREE.MathUtils.damp(this.posX, 0, 8.0, safeDt);
        this.posZ = THREE.MathUtils.damp(this.posZ, 0, 8.0, safeDt);
        desiredSpeed = 0;
      }
    } else if (movementMode === 'chase') {
      const chaseLimit = MAX_WALK_RADIUS - 0.16;
      if (hasActiveCursor) {
        const distFromCenter = Math.hypot(this.smoothWorldCursorX, this.smoothWorldCursorZ);
        if (distFromCenter > chaseLimit) {
          const s = chaseLimit / distFromCenter;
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
      const stopDist = this.smoothWorldCursorY > 1.32 ? 0.42 : 0.50;

      // Hysteresis prevents micro-stepping/vibration when cursor hovers right on him or at the edge!
      if (!hasActiveCursor || this.excitedEnergy >= 0.45 || this.hiWaveTimer > 0.45) {
        this.isChasingMove = false;
      } else if (!this.isChasingMove && dist > stopDist + 0.15) {
        this.isChasingMove = true;
      } else if (this.isChasingMove && dist < stopDist - 0.04) {
        this.isChasingMove = false;
      }

      const moveRamp = this.isChasingMove
        ? smoothstep(stopDist - 0.04, stopDist + 0.34, dist)
        : 0;

      // 100% continuous heading blend (zero hard jump when cursor crosses over him or edge!)
      const cameraFaceHeading = Math.atan2(
        this.smoothCursorX * 0.65 - this.posX * 0.20,
        3.1 - this.posZ * 0.2,
      );
      const rawCursorFaceHeading = Math.atan2(toCursorX, Math.max(0.45, toCursorZ));
      const cursorFaceBlend = hasActiveCursor
        ? smoothstep(0.28, 0.72, horizDistToCursor)
        : 0;
      const cursorFaceHeading = normalizeAngle(
        cameraFaceHeading +
          normalizeAngle(rawCursorFaceHeading - cameraFaceHeading) * cursorFaceBlend,
      );

      const walkHeading = dist > 0.14 ? Math.atan2(dx, dz) : cursorFaceHeading;
      const targetHeading = normalizeAngle(
        cursorFaceHeading + normalizeAngle(walkHeading - cursorFaceHeading) * moveRamp,
      );

      const headingErr = normalizeAngle(targetHeading - this.heading);
      const turnRate = THREE.MathUtils.lerp(6.8, 11.2, moveRamp);
      this.heading = normalizeAngle(
        this.heading + headingErr * (1 - Math.exp(-turnRate * safeDt)),
      );

      const alignment = Math.max(0.32, Math.cos(headingErr));
      desiredSpeed = maxSpeed * moveRamp * alignment;
    } else {
      const dx = this.targetX - this.posX;
      const dz = this.targetZ - this.posZ;
      const dist = Math.hypot(dx, dz);

      if (this.roamPauseTimer > 0 && !this.hasUserWaypoint) {
        this.roamPauseTimer -= safeDt;
        const viewerHeading = hasActiveCursor
          ? Math.atan2(toCursorX, Math.max(0.45, toCursorZ))
          : Math.atan2(-this.posX * 0.3, 3.4 - this.posZ);
        const angleErr = normalizeAngle(viewerHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-7.0 * safeDt)),
        );
        desiredSpeed = 0;

        if (this.roamPauseTimer <= 0) {
          this.pickNextRoamWaypoint();
        }
      } else if (dist > 0.10 && this.excitedEnergy < 0.45) {
        const roamRamp = smoothstep(0.08, 0.34, dist);
        const desiredHeading = Math.atan2(dx, dz);
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-9.5 * safeDt)),
        );
        const alignment = Math.max(0.25, Math.cos(angleErr));
        desiredSpeed = Math.min(maxSpeed, (dist * 2.1 + 0.25) * roamRamp) * alignment;
      } else {
        this.hasUserWaypoint = false;
        this.roamPauseTimer = 0.85 + Math.random() * 0.8;
        desiredSpeed = 0;
      }
    }

    if (reducedMotion) {
      desiredSpeed *= 0.45;
    }

    this.currentSpeed = THREE.MathUtils.damp(this.currentSpeed, desiredSpeed, 9.5, safeDt);
    this.posX += Math.sin(this.heading) * this.currentSpeed * safeDt;
    this.posZ += Math.cos(this.heading) * this.currentSpeed * safeDt;

    const radialDist = Math.hypot(this.posX, this.posZ);
    if (radialDist > MAX_WALK_RADIUS) {
      this.posX = (this.posX / radialDist) * MAX_WALK_RADIUS;
      this.posZ = (this.posZ / radialDist) * MAX_WALK_RADIUS;
    }

    const speedRatio = THREE.MathUtils.clamp(this.currentSpeed / 1.15, 0, 1.35);
    this.walkBlend = THREE.MathUtils.damp(
      this.walkBlend,
      Math.min(1, speedRatio),
      10.0,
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

    const forwardClamped = Math.max(0.55, localForward);
    const rawAimElev = THREE.MathUtils.clamp(
      Math.atan2(relWorldY + 0.05, Math.hypot(forwardClamped, localLeft * 0.45)),
      -0.46,
      1.02,
    );
    // Smoothly calm lateral aim when cursor sits directly on him (prevents left/right head & body jitter)
    const directAimLat = THREE.MathUtils.clamp(
      Math.atan2(localLeft, forwardClamped),
      -0.74,
      0.74,
    );
    const closeCalmBlend = smoothstep(0.18, 0.52, horizDistToCursor);
    const rawAimLat = THREE.MathUtils.lerp(
      THREE.MathUtils.clamp(this.smoothCursorX * 0.22, -0.25, 0.25),
      directAimLat,
      closeCalmBlend,
    );
    // Responsive aim damping prevents snaps without introducing sluggish lag
    this.smoothAimElev = THREE.MathUtils.damp(this.smoothAimElev, rawAimElev, 11.0, safeDt);
    this.smoothAimLat = THREE.MathUtils.damp(this.smoothAimLat, rawAimLat, 11.0, safeDt);
    const aimElev = this.smoothAimElev;
    const aimLat = this.smoothAimLat;

    // Detect whether user is actively moving the cursor; when standing idle, let hands rest naturally!
    if (hasActiveCursor) {
      const cursorDelta = Math.hypot(
        targetCursorX - this.lastRawCursorX,
        targetCursorY - this.lastRawCursorY,
      );
      if (cursorDelta > 0.006) {
        this.cursorActiveTimer = 1.15;
      } else {
        this.cursorActiveTimer = Math.max(0, this.cursorActiveTimer - safeDt);
      }
      this.lastRawCursorX = targetCursorX;
      this.lastRawCursorY = targetCursorY;
    } else {
      this.cursorActiveTimer = Math.max(0, this.cursorActiveTimer - safeDt * 3.0);
    }

    // Smooth continuous reach envelope (gradually relaxes back to rest instead of hard cutoff)
    const isOrbit = interactionMode === 'orbit';
    const activeTimerFactor = smoothstep(0.0, 0.25, this.cursorActiveTimer);
    const chaseActivity =
      movementMode === 'chase' ? Math.max(smoothstep(0.05, 0.22, this.walkBlend), activeTimerFactor) : 0;
    const roamActivity =
      movementMode === 'roam' ? activeTimerFactor * smoothstep(1.35, 0.95, dist3D) : 0;
    const exciteSuppression =
      (1 - smoothstep(0.2, 0.45, this.excitedEnergy)) * (1 - smoothstep(0.15, 0.5, this.hiWaveBlend));

    const baseWantReach =
      movementMode !== 'seated' && hasActiveCursor && !isOrbit
        ? Math.max(chaseActivity, roamActivity) * exciteSuppression
        : 0;

    // Left arm (+X) leads when aimLat >= -0.15; gently eases back if cursor is far to his Right
    const leftSideWeight = 1.0 - smoothstep(-0.18, -0.68, aimLat) * 0.55;
    // Right arm (-X) leads when aimLat <= +0.15; gently eases back if cursor is far to his Left
    const rightSideWeight = 1.0 - smoothstep(0.18, 0.68, aimLat) * 0.55;

    this.reachBlendL = THREE.MathUtils.damp(this.reachBlendL, baseWantReach * leftSideWeight, 8.5, safeDt);
    this.reachBlendR = THREE.MathUtils.damp(this.reachBlendR, baseWantReach * rightSideWeight, 8.5, safeDt);

    const isCursorHighInAir =
      hasActiveCursor &&
      !isOrbit &&
      movementMode === 'chase' &&
      activeTimerFactor > 0.2 &&
      this.smoothWorldCursorY > 1.32 &&
      horizDistToCursor < 1.35 &&
      this.excitedEnergy < 0.3;
    this.airHopBlend = THREE.MathUtils.damp(
      this.airHopBlend,
      isCursorHighInAir ? 1 : 0,
      7.5,
      safeDt,
    );

    // 5. Procedural Mixamo Bipedal Gait, Anti-Overlap Dual-Hand Catching & Expressive Gaze
    const w = smoothstep(0, 1, this.walkBlend) * motionScale;
    // Cubic ease-in-out S-curve on arm raise/lower so hand rotation feels plush & organic!
    const reachL = smoothstep(0, 1, this.reachBlendL) * motionScale;
    const reachR = smoothstep(0, 1, this.reachBlendR) * motionScale;
    const maxReach = Math.max(reachL, reachR);

    // Continuous hop & grab phases prevent any abrupt mid-cycle jump!
    if (this.airHopBlend > 0.01) {
      this.hopPhase += safeDt * 6.2;
    } else {
      this.hopPhase = 0;
    }
    this.grabPhase += safeDt * (4.8 + maxReach * 1.6);

    const phaseL = this.stridePhase;
    const phaseR = this.stridePhase + Math.PI;
    const sinL = Math.sin(phaseL);
    const cosL = Math.cos(phaseL);
    const sinR = Math.sin(phaseR);
    const cosR = Math.cos(phaseR);
    const liftL = Math.max(0, cosL);
    const liftR = Math.max(0, cosR);

    const stepBob = Math.abs(Math.sin(phaseL)) * 0.052 * w;
    const airHopWave = Math.pow(Math.max(0, Math.sin(this.hopPhase)), 2.0);
    const airHopLift = this.airHopBlend * airHopWave * 0.12 * motionScale;

    const hipRoll = -sinL * 0.058 * w;
    const hipTwist = -sinL * 0.082 * w;

    const breath = Math.sin(elapsed * 2.1) * 0.018 * motionScale * (1 - w * 0.45);
    const idleSway = Math.sin(elapsed * 0.95) * 0.016 * motionScale * (1 - w) * (1 - maxReach);

    const fallbackYaw = normalizeAngle(this.smoothCursorX * 0.48 - this.heading * 0.5);
    const rawLookYaw = hasActiveCursor && !isOrbit ? aimLat * 0.86 : fallbackYaw;
    const targetLookYaw = THREE.MathUtils.clamp(
      rawLookYaw * (1 - w * 0.15) + idleSway,
      -0.72,
      0.72,
    );
    this.smoothLookYaw = THREE.MathUtils.damp(this.smoothLookYaw, targetLookYaw, 14.0, safeDt);
    const totalLookYaw = this.smoothLookYaw;

    const cursorPitch =
      hasActiveCursor && !isOrbit
        ? -aimElev * 0.56
        : -this.smoothCursorY * 0.26;
    const targetLookPitch = THREE.MathUtils.clamp(
      cursorPitch - this.hoverBlend * 0.045 - this.excitedEnergy * 0.09,
      -0.56,
      0.40,
    );
    this.smoothLookPitch = THREE.MathUtils.damp(this.smoothLookPitch, targetLookPitch, 14.0, safeDt);
    const totalLookPitch = this.smoothLookPitch;

    const wave = smoothstep(0, 1, this.hiWaveBlend) * motionScale;

    const targetHeadCock = THREE.MathUtils.clamp(
      -aimLat * 0.14 * maxReach +
        -this.smoothCursorX * 0.075 * (1 - maxReach) +
        this.hoverBlend * 0.045 +
        Math.sin(elapsed * 1.4) * 0.014 * motionScale -
        wave * (0.085 + 0.04 * Math.sin(this.hiWavePhase * 0.5)) +
        this.excitedEnergy * 0.06 * Math.sin(elapsed * 9.0),
      -0.24,
      0.24,
    );
    this.smoothHeadCock = THREE.MathUtils.damp(this.smoothHeadCock, targetHeadCock, 10.5, safeDt);
    const headCock = this.smoothHeadCock;

    const targetSpinePitch = maxReach * THREE.MathUtils.clamp(0.08 - aimElev * 0.15, -0.15, 0.16);
    this.smoothSpinePitch = THREE.MathUtils.damp(this.smoothSpinePitch, targetSpinePitch, 10.5, safeDt);
    const reachSpinePitch = this.smoothSpinePitch;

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

      const closeBoost = THREE.MathUtils.clamp(1.25 - dist3D * 0.5, 0.25, 0.85);
      const grabL = Math.sin(this.grabPhase) * closeBoost * reachL;
      const grabR = Math.sin(this.grabPhase + Math.PI) * closeBoost * reachR;
      const hopReachBoost = this.airHopBlend * airHopWave * 0.07;

      // === LEFT ARM (+X side) ===
      const leftWalkSwingY = -sinR * 0.24 * w;
      const leftElev = THREE.MathUtils.clamp(
        aimElev * 0.34 + 0.02 + grabL * 0.06 + hopReachBoost * 0.6,
        -0.34,
        0.16, // stays cleanly outside his wide fluffy koala cheeks with zero head overlap
      );
      const leftHeightClear = smoothstep(-0.05, 0.16, leftElev) * 0.14;
      const leftReachYaw = THREE.MathUtils.clamp(
        -0.14 + Math.max(0, aimLat) * 0.22 + leftHeightClear + grabL * 0.03,
        -0.18,
        0.16,
      );

      const lShoulderZ = THREE.MathUtils.lerp(
        -0.06 + armBreath * 0.2 + this.excitedEnergy * 0.04,
        THREE.MathUtils.clamp(leftElev * 0.10, -0.04, 0.04),
        reachL,
      );

      // Standing (reach=0) preserved EXACTLY as approved: arm=[1.00, -0.21, -0.65], fore=[1.00, 0.06, 0], hand=[0.56, -0.50, 0]
      // Raised (reach=1): unwinds Rx -> 0 so open grey palm pad faces forward (+Z) & stays well clear of cheeks!
      const lArmRx = THREE.MathUtils.lerp(1.0, 0.0, reachL);
      const lArmRy = THREE.MathUtils.lerp(-0.21 + leftWalkSwingY, leftReachYaw, reachL);
      const lArmRz = THREE.MathUtils.lerp(
        -0.65 + armBreath + hoverLift + this.excitedEnergy * 0.08,
        leftElev,
        reachL,
      );

      const lForeRx = THREE.MathUtils.lerp(1.0, 0.0, reachL);
      const lForeRy = THREE.MathUtils.lerp(
        0.06 - Math.max(0, sinR) * 0.12 * w,
        0.12 - Math.max(0, -grabL) * 0.06,
        reachL,
      );
      const lForeRz = THREE.MathUtils.lerp(0.0, 0.12 + grabL * 0.06, reachL);

      const lHandRx = THREE.MathUtils.lerp(0.56, 0.0, reachL);
      const lHandRy = THREE.MathUtils.lerp(-0.5, 0.04 - Math.max(0, -grabL) * 0.06, reachL);
      const lHandRz = THREE.MathUtils.lerp(0.0, 0.08 + grabL * 0.06, reachL);

      applyCharacterDelta(this.leftShoulder, 0, 0, lShoulderZ, 'ZYX');
      applyCharacterDelta(this.leftArm, lArmRx, lArmRy, lArmRz, 'ZYX');
      applyCharacterDelta(this.leftForeArm, lForeRx, lForeRy, lForeRz, 'ZYX');
      applyCharacterDelta(this.leftHand, lHandRx, lHandRy, lHandRz, 'ZYX');

      // Softly curled fingers at rest -> cute open splayed paws when raised (gentle playful flex on grab beat)
      const lFingerCurl = THREE.MathUtils.lerp(0.28, 0.04 + Math.max(0, -grabL) * 0.22, reachL);
      for (let i = 0; i < this.leftFingers.length; i++) {
        applyCharacterDelta(this.leftFingers[i], 0, -lFingerCurl, 0, 'ZYX');
      }

      // === RIGHT ARM (-X side, exact YZ-plane mirror: Rx same sign, Ry & Rz flipped!) ===
      const rightReach = reachR * (1 - wave);
      // Wide-clear wave swing: hand & fingertips stay 9-18cm clear of head/cheeks across full wave cycle
      const waveSwing = Math.sin(this.hiWavePhase);
      const waveForeFlutter = wave * waveSwing * 0.22;
      const waveHandFlutter = wave * waveSwing * 0.26;
      const rightWalkSwingY = sinL * 0.24 * w * (1 - wave);

      const rightElev = THREE.MathUtils.clamp(
        aimElev * 0.34 + 0.02 + grabR * 0.06 + hopReachBoost * 0.6,
        -0.34,
        0.16,
      );
      const rightHeightClear = smoothstep(-0.05, 0.16, rightElev) * 0.14;
      const rightReachYaw = THREE.MathUtils.clamp(
        0.14 + Math.min(0, aimLat) * 0.22 - rightHeightClear + grabR * 0.03,
        -0.16,
        0.18,
      );

      const baseRightShoulderZ = THREE.MathUtils.lerp(0.06 - armBreath * 0.2, 0.02, wave);
      const rShoulderZ = THREE.MathUtils.lerp(
        baseRightShoulderZ,
        THREE.MathUtils.clamp(-rightElev * 0.10, -0.04, 0.04),
        rightReach,
      );

      // Standing (reach=0, wave=0) preserved EXACTLY as approved;
      // Hi Wave (wave=1): arm held comfortably out & slightly forward, open palm waving completely clear of head!
      const rArmRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach);
      const rArmRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.21 + rightWalkSwingY, 0.14, wave),
        rightReachYaw,
        rightReach,
      );
      const rArmRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.65 - armBreath - hoverLift, -0.02, wave),
        -rightElev,
        rightReach,
      );

      const rForeRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach);
      const rForeRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(-0.06 + Math.max(0, sinL) * 0.12 * w, 0.06, wave),
        -0.12 + Math.max(0, -grabR) * 0.06,
        rightReach,
      );
      const rForeRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, -0.04 + waveForeFlutter, wave),
        -0.12 - grabR * 0.06,
        rightReach,
      );

      const rHandRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.56, 0.0, wave), 0.0, rightReach);
      const rHandRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.5, 0.04, wave),
        -0.04 + Math.max(0, -grabR) * 0.06,
        rightReach,
      );
      const rHandRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, -0.05 + waveHandFlutter, wave),
        -0.08 - grabR * 0.06,
        rightReach,
      );

      applyCharacterDelta(this.rightShoulder, 0, 0, rShoulderZ, 'ZYX');
      applyCharacterDelta(this.rightArm, rArmRx, rArmRy, rArmRz, 'ZYX');
      applyCharacterDelta(this.rightForeArm, rForeRx, rForeRy, rForeRz, 'ZYX');
      applyCharacterDelta(this.rightHand, rHandRx, rHandRy, rHandRz, 'ZYX');

      const rFingerCurl = THREE.MathUtils.lerp(
        0.28 * (1 - wave) + 0.02 * wave,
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

    // 7. Live Expressive Face Animation (Eyebrows, Blinking, Cursor Eye-Gaze, Happy Squint & Dynamic Smile)
    // Spontaneous natural blinking every 2.4–5.0s (with occasional cute double-blink!)
    let blinkVal = 0;
    if (this.blinkPhase > 0) {
      // Fast natural blink (~0.19s total: snappy close, smooth open)
      this.blinkPhase += safeDt / 0.19;
      if (this.blinkPhase >= 1) {
        this.blinkPhase = 0;
        if (this.doubleBlinkPending) {
          this.doubleBlinkPending = false;
          this.blinkTimer = 0.14;
        } else {
          this.blinkTimer = 2.4 + Math.random() * 2.6;
        }
      } else {
        const bp = this.blinkPhase;
        blinkVal = bp < 0.42 ? smoothstep(0, 0.42, bp) : 1 - smoothstep(0.42, 1.0, bp);
      }
    } else {
      this.blinkTimer -= safeDt;
      if (this.blinkTimer <= 0) {
        this.blinkPhase = 0.001;
        this.doubleBlinkPending = Math.random() < 0.22;
      }
    }

    // Eye gaze tracks cursor subtly ahead of head turn (+X is character-left, +Y is up)
    const rawEyeX =
      wave > 0.25
        ? Math.sin(this.hiWavePhase * 0.5) * 0.12
        : hasActiveCursor && !isOrbit
          ? THREE.MathUtils.clamp(aimLat * 1.15, -1, 1)
          : THREE.MathUtils.clamp(this.smoothCursorX * 0.65 + Math.sin(elapsed * 0.7) * 0.12, -0.85, 0.85);
    const rawEyeY =
      wave > 0.25
        ? 0.14
        : hasActiveCursor && !isOrbit
          ? THREE.MathUtils.clamp(aimElev * 0.95, -0.85, 0.95)
          : THREE.MathUtils.clamp(this.smoothCursorY * 0.5 + Math.sin(elapsed * 0.55) * 0.08, -0.7, 0.75);
    this.smoothEyeLookX = THREE.MathUtils.damp(this.smoothEyeLookX, rawEyeX * motionScale, 15.0, safeDt);
    this.smoothEyeLookY = THREE.MathUtils.damp(this.smoothEyeLookY, rawEyeY * motionScale, 15.0, safeDt);

    // Expressive eyebrows: lift happily on Hi wave / bounce / hover / air-hop, tilt playfully when curious!
    const joyBoost = Math.max(wave * 0.9, this.excitedEnergy * 1.0);
    const playBoost = Math.max(maxReach * 0.65, this.airHopBlend * 0.85, this.hoverBlend * 0.55);
    const targetBrowRaise = THREE.MathUtils.clamp(
      0.06 +
        joyBoost * 0.82 +
        playBoost * 0.34 +
        this.smoothEyeLookY * 0.18 +
        Math.sin(elapsed * 1.35) * 0.04 * motionScale,
      -0.35,
      1.0,
    );
    const targetBrowTilt = THREE.MathUtils.clamp(
      (hasActiveCursor && !isOrbit ? aimLat * 0.55 : 0) +
        wave * 0.28 +
        Math.sin(elapsed * 0.85) * 0.08 * (1 - w),
      -0.85,
      0.85,
    );
    this.smoothBrowRaise = THREE.MathUtils.damp(this.smoothBrowRaise, targetBrowRaise, 10.5, safeDt);
    this.smoothBrowTilt = THREE.MathUtils.damp(this.smoothBrowTilt, targetBrowTilt, 9.5, safeDt);

    // Happy smile-squint curves lower eyelids gently upward during Hi wave & delighted bounce!
    const targetHappySquint = THREE.MathUtils.clamp(
      wave * 0.36 + this.excitedEnergy * 0.52 + this.hoverBlend * 0.14,
      0,
      0.62,
    );
    this.smoothHappySquint = THREE.MathUtils.damp(
      this.smoothHappySquint,
      targetHappySquint * motionScale,
      9.0,
      safeDt,
    );

    // Dynamic mouth: warm soft smile at idle -> big bright joyful open grin on Hi wave, click bounce, or playful chase!
    const targetSmile = THREE.MathUtils.clamp(
      0.42 +
        joyBoost * 0.56 +
        this.hoverBlend * 0.30 +
        maxReach * 0.24 +
        this.airHopBlend * 0.22 +
        Math.sin(elapsed * 1.1) * 0.04,
      0.2,
      1.0,
    );
    const targetMouthOpen = THREE.MathUtils.clamp(
      0.16 +
        wave * 0.72 +
        this.excitedEnergy * 0.84 +
        this.hoverBlend * 0.28 +
        maxReach * 0.34 +
        this.airHopBlend * 0.42 +
        Math.max(0, Math.sin(elapsed * 1.5)) * 0.06,
      0.0,
      1.0,
    );
    this.smoothSmile = THREE.MathUtils.damp(this.smoothSmile, targetSmile, 8.5, safeDt);
    this.smoothMouthOpen = THREE.MathUtils.damp(this.smoothMouthOpen, targetMouthOpen, 9.5, safeDt);

    this.expressionOut.blink = blinkVal;
    this.expressionOut.happySquint = this.smoothHappySquint;
    this.expressionOut.eyeLookX = this.smoothEyeLookX;
    this.expressionOut.eyeLookY = this.smoothEyeLookY;
    this.expressionOut.browRaise = this.smoothBrowRaise;
    this.expressionOut.browTilt = this.smoothBrowTilt;
    this.expressionOut.smile = this.smoothSmile;
    this.expressionOut.mouthOpen = this.smoothMouthOpen;

    return {
      excited: this.excitedEnergy,
      hoverBlend: this.hoverBlend,
      walkBlend: this.walkBlend,
      worldX: this.posX,
      worldZ: this.posZ,
      liftY,
      heading: this.heading,
      expression: this.expressionOut,
    };
  }
}
