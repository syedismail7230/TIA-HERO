import * as THREE from 'three';
import type {
  EarMotionState,
  FaceExpressionState,
  FurPhysicsState,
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
  isHoldingCursor: boolean;
  holdingHand: 'left' | 'right';
  expression: FaceExpressionState;
  ears: EarMotionState;
  furPhysics: FurPhysicsState;
}

// Pre-allocated math helpers (zero GC allocations inside render loop)
const _pivotEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _pivotDeltaQuat = new THREE.Quaternion();
const _localDeltaQuat = new THREE.Quaternion();
const _pivotWorldQuatInv = new THREE.Quaternion();
const _palmTmpA = new THREE.Vector3();
const _palmTmpB = new THREE.Vector3();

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

const ROAM_RADIUS = 1.15;
const MAX_WALK_RADIUS = 1.65;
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
  private leftMiddleFinger: BoneBinding | null = null;
  private leftFingers: BoneBinding[] = [];

  // Mixamo Right Arm (-X side)
  private rightShoulder: BoneBinding | null = null;
  private rightArm: BoneBinding | null = null;
  private rightForeArm: BoneBinding | null = null;
  private rightHand: BoneBinding | null = null;
  private rightMiddleFinger: BoneBinding | null = null;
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

  // Live facial expression state (spontaneous blinks, gaze tracking, expressive brows, smile & blush)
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
  private smoothBlush = 0;

  // Tactile multi-zone interaction energies & top-right joy state
  private headPatEnergy = 0;
  private headPatPhase = 0;
  private noseBoopEnergy = 0;
  private bellyTickleEnergy = 0;
  private bellyTicklePhase = 0;
  private earTouchEnergy = 0;
  private earTouchSide = 0; // +1 = left ear (+X), -1 = right ear (-X)
  private topRightHappyBlend = 0;
  private wasTopRightHappy = false;
  private topRightDancePhase = 0;

  // Mischievous cursor grab & runaway state
  private isHoldingCursor = false;
  private holdingHand: 'left' | 'right' = 'left';
  private holdBlendL = 0;
  private holdBlendR = 0;
  private runawayTargetX = 1.4;
  private runawayTargetZ = 0.08;
  private runawayPauseTimer = 0;
  private grabTugStrain = 0;
  private grabPullX = 0;
  private grabPullY = 0;
  private escapeSurpriseEnergy = 0;

  // Coupled second-order spring-damper physics for realistic plush ears (flap, swivel, tilt)
  private earLFlap = 0;
  private earLFlapVel = 0;
  private earLTwist = 0;
  private earLTwistVel = 0;
  private earLPitch = 0;
  private earLPitchVel = 0;

  private earRFlap = 0;
  private earRFlapVel = 0;
  private earRTwist = 0;
  private earRTwistVel = 0;
  private earRPitch = 0;
  private earRPitchVel = 0;

  private earTwitchTimer = 2.6;
  private prevLiftY = 0;
  private prevLiftVelY = 0;
  private prevLookYaw = 0;
  private prevHeadCock = 0;
  private prevHeading = 0;

  // Coupled second-order spring-damper physics for full-body plush fur (inertia, wind, puff & touch ripple)
  private furSwayX = 0;
  private furSwayXVel = 0;
  private furSwayY = 0;
  private furSwayYVel = 0;
  private furSwayZ = 0;
  private furSwayZVel = 0;
  private furPuff = 0;
  private furPuffVel = 0;
  private furWind = 0;
  private furAngYaw = 0;
  private furAngYawVel = 0;
  private furAngCock = 0;
  private furAngCockVel = 0;
  private furRippleAmp = 0;
  private furRipplePhase = 0;
  private furRippleSideX = 0;
  private furRippleHeightY = 0.65;
  private prevPosX = 0;
  private prevPosZ = 0;
  private prevLocalVelX = 0;
  private prevLocalVelZ = 0;

  private readonly expressionOut: FaceExpressionState = {
    blink: 0,
    happySquint: 0,
    eyeLookX: 0,
    eyeLookY: 0,
    browRaise: 0.08,
    browTilt: 0,
    smile: 0.55,
    mouthOpen: 0.42,
    blush: 0,
  };

  private readonly earsOut: EarMotionState = {
    leftFlap: 0,
    leftTwist: 0,
    leftPitch: 0,
    rightFlap: 0,
    rightTwist: 0,
    rightPitch: 0,
  };

  private readonly furPhysicsOut: FurPhysicsState = {
    swayX: 0,
    swayY: 0,
    swayZ: 0,
    angYawVel: 0,
    angCockVel: 0,
    puff: 0,
    wind: 0,
    rippleAmp: 0,
    ripplePhase: 0,
    rippleSideX: 0,
    rippleHeightY: 0.65,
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
      if (b) {
        this.leftFingers.push(b);
        if (name === 'mixamorigLeftHandMiddle1') {
          this.leftMiddleFinger = b;
        }
      }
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
      if (b) {
        this.rightFingers.push(b);
        if (name === 'mixamorigRightHandMiddle1') {
          this.rightMiddleFinger = b;
        }
      }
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
      this.earLFlapVel += 2.2;
      this.earRFlapVel += 2.2;
      this.earLTwistVel += 1.6;
      this.earRTwistVel += 1.6;
    }
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 2.35);
  }

  public triggerGreet(strong = true): void {
    this.bounceVel = strong ? 2.85 : 1.9;
    this.excitedEnergy = 1.0;
    this.spinVel = strong ? 1.95 : 1.25;
    this.earLFlapVel += strong ? 3.2 : 2.0;
    this.earRFlapVel += strong ? 2.8 : 1.8;
    this.earLTwistVel += 1.5;
    this.earRTwistVel += 1.5;
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.2);
  }

  public triggerEarFlick(side: 'left' | 'right', gentle = false): void {
    const dir = side === 'left' ? 1 : -1;
    const mag = gentle ? 0.62 : 1.0;
    this.earTouchSide = dir;
    this.earTouchEnergy = Math.min(1.0, Math.max(this.earTouchEnergy, 0.72 * mag + 0.28));
    if (side === 'left') {
      this.earLFlapVel += 5.4 * mag;
      this.earLTwistVel += 4.2 * mag;
      this.earLPitchVel += 2.1 * mag;
      // Opposite ear perks subtly in sympathetic response
      this.earRFlapVel += 1.6 * mag;
      this.earRTwistVel += 1.2 * mag;
    } else {
      this.earRFlapVel += 5.4 * mag;
      this.earRTwistVel += 4.2 * mag;
      this.earRPitchVel += 2.1 * mag;
      this.earLFlapVel += 1.6 * mag;
      this.earLTwistVel += 1.2 * mag;
    }
    // Live fur physics ripple through the touched ear fluff
    this.furRippleSideX = dir * 0.36;
    this.furRippleHeightY = 0.80;
    this.furRippleAmp = Math.max(this.furRippleAmp, 0.92 * mag);
    this.furSwayXVel -= dir * 2.4 * mag;
    this.furPuffVel += 1.4 * mag;
    if (!gentle) {
      this.bounceVel = Math.max(this.bounceVel, 0.95);
    }
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 0.9);
  }

  public triggerNoseBoop(): void {
    this.noseBoopEnergy = 1.0;
    this.bounceVel = Math.max(this.bounceVel, 1.65);
    this.spinVel += (Math.random() < 0.5 ? 1 : -1) * 1.15;
    // Startled cute blink
    if (this.blinkPhase === 0) {
      this.blinkPhase = 0.001;
      this.doubleBlinkPending = false;
    }
    // Both ears pop perkily up & forward then bounce!
    this.earLFlapVel += 4.6;
    this.earRFlapVel += 4.6;
    this.earLTwistVel += 3.2;
    this.earRTwistVel += 3.2;
    this.earLPitchVel -= 2.4;
    this.earRPitchVel -= 2.4;
    // Startled radial fur fluff puff-out + face ripple!
    this.furPuffVel += 4.8;
    this.furSwayZVel -= 3.0;
    this.furRippleSideX = 0;
    this.furRippleHeightY = 0.64;
    this.furRippleAmp = 1.0;
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.15);
  }

  public triggerHeadPat(strength = 1.0): void {
    this.headPatEnergy = Math.min(1.0, Math.max(this.headPatEnergy, 0.78 * strength + 0.22));
    // Soft plush compression press downward on both ears as hand pets his crown
    this.earLFlapVel -= 2.4 * strength;
    this.earRFlapVel -= 2.4 * strength;
    this.earLTwistVel -= 1.6 * strength;
    this.earRTwistVel -= 1.6 * strength;
    // Gentle plush compression & warm ripple on crown/cheek fur
    this.furPuffVel -= 2.8 * strength;
    this.furSwayYVel -= 1.8 * strength;
    this.furRippleSideX = 0;
    this.furRippleHeightY = 0.88;
    this.furRippleAmp = Math.max(this.furRippleAmp, 0.72 * strength);
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.2);
  }

  public triggerBellyTickle(): void {
    this.bellyTickleEnergy = 1.0;
    this.excitedEnergy = Math.max(this.excitedEnergy, 0.85);
    this.bounceVel = Math.max(this.bounceVel, 2.35);
    this.spinVel += (Math.random() < 0.5 ? 1 : -1) * 2.1;
    // Playful alternating floppy ear giggle bounce!
    this.earLFlapVel += 4.2;
    this.earRFlapVel -= 3.6;
    this.earLTwistVel += 2.6;
    this.earRTwistVel -= 2.2;
    // Playful giggle ripple across his soft ivory belly fluff!
    this.furPuffVel += 2.8;
    this.furRippleSideX = 0;
    this.furRippleHeightY = 0.30;
    this.furRippleAmp = 1.0;
    this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.25);
  }

  public isHolding(): boolean {
    return this.isHoldingCursor;
  }

  public getHoldingHand(): 'left' | 'right' {
    return this.holdingHand;
  }

  public isBusyForGrab(): boolean {
    return (
      this.hiWaveTimer > 0.1 ||
      this.hiWaveBlend > 0.2 ||
      this.headPatEnergy > 0.25 ||
      this.noseBoopEnergy > 0.25 ||
      this.bellyTickleEnergy > 0.25 ||
      this.earTouchEnergy > 0.25 ||
      this.escapeSurpriseEnergy > 0.3
    );
  }

  public startCursorGrab(hand: 'left' | 'right'): void {
    this.isHoldingCursor = true;
    this.holdingHand = hand;
    this.grabTugStrain = 0;
    this.grabPullX = 0;
    this.grabPullY = 0;
    this.escapeSurpriseEnergy = 0;
    this.runawayTargetX = this.posX >= 0 ? -1.44 : 1.44;
    this.runawayTargetZ = THREE.MathUtils.clamp((Math.random() - 0.5) * 0.26, -0.16, 0.16);
    this.runawayPauseTimer = 0.08;
    // Mischievous catch hop & perky ear burst!
    this.bounceVel = Math.max(this.bounceVel, 2.05);
    this.earLFlapVel += 3.8;
    this.earRFlapVel += 3.8;
    this.earLTwistVel += 2.5;
    this.earRTwistVel += 2.5;
  }

  public setGrabTug(strain: number, pullX: number, pullY: number): void {
    this.grabTugStrain = THREE.MathUtils.clamp(strain, 0, 1);
    this.grabPullX = THREE.MathUtils.clamp(pullX, -1, 1);
    this.grabPullY = THREE.MathUtils.clamp(pullY, -1, 1);
  }

  public releaseCursorGrab(escapedByForce: boolean): void {
    if (!this.isHoldingCursor) return;
    this.isHoldingCursor = false;
    this.grabTugStrain = 0;
    this.grabPullX = 0;
    this.grabPullY = 0;
    if (escapedByForce) {
      this.escapeSurpriseEnergy = 1.0;
      this.bounceVel = Math.max(this.bounceVel, 1.55);
      this.spinVel += (this.holdingHand === 'left' ? -1 : 1) * 1.35;
      if (this.blinkPhase === 0) {
        this.blinkPhase = 0.001;
        this.doubleBlinkPending = false;
      }
      // Dramatic surprised ear flop & rebound!
      this.earLFlapVel -= 4.2;
      this.earRFlapVel -= 4.2;
      this.earLTwistVel -= 3.0;
      this.earRTwistVel -= 3.0;
      this.roamPauseTimer = Math.max(this.roamPauseTimer, 1.0);
    }
  }

  public getHandWorldPosition(side: 'left' | 'right', out: THREE.Vector3): boolean {
    const handBinding = side === 'left' ? this.leftHand : this.rightHand;
    if (!handBinding) return false;
    handBinding.bone.getWorldPosition(_palmTmpA);
    const midBinding = side === 'left' ? this.leftMiddleFinger : this.rightMiddleFinger;
    if (midBinding) {
      midBinding.bone.getWorldPosition(_palmTmpB);
      out.copy(_palmTmpA).lerp(_palmTmpB, 0.58);
    } else {
      out.copy(_palmTmpA);
    }
    return true;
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
    this.smoothBlush = 0;
    this.headPatEnergy = 0;
    this.headPatPhase = 0;
    this.noseBoopEnergy = 0;
    this.bellyTickleEnergy = 0;
    this.bellyTicklePhase = 0;
    this.earTouchEnergy = 0;
    this.earTouchSide = 0;
    this.topRightHappyBlend = 0;
    this.wasTopRightHappy = false;
    this.topRightDancePhase = 0;
    this.isHoldingCursor = false;
    this.holdingHand = 'left';
    this.holdBlendL = 0;
    this.holdBlendR = 0;
    this.runawayTargetX = 1.4;
    this.runawayTargetZ = 0.08;
    this.runawayPauseTimer = 0;
    this.grabTugStrain = 0;
    this.grabPullX = 0;
    this.grabPullY = 0;
    this.escapeSurpriseEnergy = 0;
    this.earLFlap = 0;
    this.earLFlapVel = 0;
    this.earLTwist = 0;
    this.earLTwistVel = 0;
    this.earLPitch = 0;
    this.earLPitchVel = 0;
    this.earRFlap = 0;
    this.earRFlapVel = 0;
    this.earRTwist = 0;
    this.earRTwistVel = 0;
    this.earRPitch = 0;
    this.earRPitchVel = 0;
    this.prevLiftY = 0;
    this.prevLiftVelY = 0;
    this.prevLookYaw = 0;
    this.prevHeadCock = 0;
    this.prevHeading = 0;
    this.furSwayX = 0;
    this.furSwayXVel = 0;
    this.furSwayY = 0;
    this.furSwayYVel = 0;
    this.furSwayZ = 0;
    this.furSwayZVel = 0;
    this.furPuff = 0;
    this.furPuffVel = 0;
    this.furWind = 0;
    this.furAngYaw = 0;
    this.furAngYawVel = 0;
    this.furAngCock = 0;
    this.furAngCockVel = 0;
    this.furRippleAmp = 0;
    this.furRipplePhase = 0;
    this.prevPosX = 0;
    this.prevPosZ = 0;
    this.prevLocalVelX = 0;
    this.prevLocalVelZ = 0;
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
    this.headPatEnergy = THREE.MathUtils.damp(this.headPatEnergy, 0, 2.2, safeDt);
    this.noseBoopEnergy = THREE.MathUtils.damp(this.noseBoopEnergy, 0, 2.8, safeDt);
    this.bellyTickleEnergy = THREE.MathUtils.damp(this.bellyTickleEnergy, 0, 2.1, safeDt);
    this.earTouchEnergy = THREE.MathUtils.damp(this.earTouchEnergy, 0, 2.8, safeDt);
    this.escapeSurpriseEnergy = THREE.MathUtils.damp(this.escapeSurpriseEnergy, 0, 2.6, safeDt);

    this.holdBlendL = THREE.MathUtils.damp(
      this.holdBlendL,
      this.isHoldingCursor && this.holdingHand === 'left' ? 1 : 0,
      14.0,
      safeDt,
    );
    this.holdBlendR = THREE.MathUtils.damp(
      this.holdBlendR,
      this.isHoldingCursor && this.holdingHand === 'right' ? 1 : 0,
      14.0,
      safeDt,
    );
    const holdAny = Math.max(this.holdBlendL, this.holdBlendR);

    if (this.headPatEnergy > 0.02) {
      this.headPatPhase += safeDt * 6.4;
    } else {
      this.headPatPhase = 0;
    }
    if (this.bellyTickleEnergy > 0.02) {
      this.bellyTicklePhase += safeDt * 13.5;
    } else {
      this.bellyTicklePhase = 0;
    }

    // Top-right corner joy detector: whenever cursor moves to top-right, the koala gets super happy!
    const rawTopRightHappy = hasActiveCursor
      ? smoothstep(0.24, 0.62, targetCursorX) * smoothstep(0.16, 0.56, targetCursorY)
      : 0;
    this.topRightHappyBlend = THREE.MathUtils.damp(
      this.topRightHappyBlend,
      rawTopRightHappy,
      7.2,
      safeDt,
    );
    const isTopRightNow = rawTopRightHappy > 0.42;
    if (isTopRightNow && !this.wasTopRightHappy) {
      // Cheerful little pop-hop & perky ear burst when entering the top-right corner!
      this.bounceVel = Math.max(this.bounceVel, 1.35);
      this.earLFlapVel += 2.6;
      this.earRFlapVel += 2.6;
      this.earLTwistVel += 1.9;
      this.earRTwistVel += 1.9;
    }
    this.wasTopRightHappy = isTopRightNow;
    if (this.topRightHappyBlend > 0.02) {
      this.topRightDancePhase += safeDt * 7.6;
    } else {
      this.topRightDancePhase = 0;
    }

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

    // 3. Lively, Fluid Steering & Bipedal Locomotion (always front-facing in chase mode, zero 180° flips!)
    let desiredSpeed = 0;
    let moveDirX = Math.sin(this.heading);
    let moveDirZ = Math.cos(this.heading);
    const maxSpeed = movementMode === 'chase' ? 2.25 : 1.35;

    const toCursorX = this.smoothWorldCursorX - this.posX;
    const toCursorZ = this.smoothWorldCursorZ - this.posZ;
    const horizDistToCursor = Math.hypot(toCursorX, toCursorZ);

    if (this.isHoldingCursor) {
      // Mischievous runaway scamper: sprints to opposite sides of the stage clutching the stolen cursor!
      const runMaxSpeed = 2.65;
      const dx = this.runawayTargetX - this.posX;
      const dz = this.runawayTargetZ - this.posZ;
      const dist = Math.hypot(dx, dz);

      if (this.runawayPauseTimer > 0) {
        this.runawayPauseTimer -= safeDt;
        // If user starts tugging while he pauses, immediately bolt to the other side!
        if (this.grabTugStrain > 0.35 && dist < 0.3) {
          this.runawayPauseTimer = 0;
        }
        const cheekyLookHeading = THREE.MathUtils.clamp(-this.posX * 0.28, -0.45, 0.45);
        const angleErr = normalizeAngle(cheekyLookHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-9.5 * safeDt)),
        );
        desiredSpeed = 0;
        if (this.runawayPauseTimer <= 0 && dist < 0.3) {
          this.runawayTargetX = this.posX >= 0 ? -1.44 : 1.44;
          this.runawayTargetZ = THREE.MathUtils.clamp((Math.random() - 0.5) * 0.28, -0.16, 0.16);
        }
      } else if (dist > 0.16) {
        moveDirX = dx / dist;
        moveDirZ = dz / dist;
        const sprintRamp = smoothstep(0.10, 0.42, dist);
        // Strictly front-facing 3/4 sprint profile so his cheeky grin & clutched cursor stay clearly visible!
        const sprintHeading = THREE.MathUtils.clamp(Math.atan2(dx, 0.58), -1.04, 1.04);
        const angleErr = normalizeAngle(sprintHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-11.5 * safeDt)),
        );
        desiredSpeed = runMaxSpeed * sprintRamp;
      } else {
        this.runawayPauseTimer = 0.5 + Math.random() * 0.45;
        desiredSpeed = 0;
      }
    } else if (movementMode === 'seated') {
      this.targetX = 0;
      this.targetZ = 0;
      const dx = -this.posX;
      const dz = -this.posZ;
      const dist = Math.hypot(dx, dz);
      const returnFactor = smoothstep(0.03, 0.22, dist);
      if (returnFactor > 0.01) {
        moveDirX = dx / dist;
        moveDirZ = dz / dist;
        const desiredHeading = THREE.MathUtils.clamp(
          Math.atan2(dx, Math.max(0.55, Math.abs(dz) + 0.55)),
          -1.0,
          1.0,
        );
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-9.0 * safeDt)),
        );
        desiredSpeed = Math.min(maxSpeed, dist * 2.6) * returnFactor;
      } else {
        const faceHeading = hasActiveCursor
          ? THREE.MathUtils.clamp(Math.atan2(toCursorX, Math.max(0.75, Math.abs(toCursorZ) + 0.75)), -0.65, 0.65)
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
      const chaseLimitX = 1.50;
      if (hasActiveCursor) {
        this.targetX = THREE.MathUtils.clamp(this.smoothWorldCursorX, -chaseLimitX, chaseLimitX);
        this.targetZ = THREE.MathUtils.clamp(this.smoothWorldCursorZ, -0.20, 0.20);
      }

      const dx = this.targetX - this.posX;
      const dz = this.targetZ - this.posZ;
      const dist = Math.hypot(dx, dz);
      const stopDist = 0.44;

      // Hysteresis prevents micro-stepping/vibration when cursor hovers right on him or above his head!
      if (!hasActiveCursor || this.excitedEnergy >= 0.45 || this.hiWaveTimer > 0.45) {
        this.isChasingMove = false;
      } else if (!this.isChasingMove && dist > stopDist + 0.16) {
        this.isChasingMove = true;
      } else if (this.isChasingMove && dist < stopDist - 0.04) {
        this.isChasingMove = false;
      }

      const moveRamp = this.isChasingMove
        ? smoothstep(stopDist - 0.04, stopDist + 0.36, dist)
        : 0;

      if (dist > 0.02) {
        moveDirX = dx / dist;
        moveDirZ = dz / dist;
      }

      // Strictly FRONT-FACING heading (clamped to ±60° max 3/4 profile — NEVER turns his back 180° to camera!)
      const cameraFaceHeading = THREE.MathUtils.clamp(
        Math.atan2(this.smoothCursorX * 0.55 - this.posX * 0.14, 3.2),
        -0.48,
        0.48,
      );
      const sideLookHeading = THREE.MathUtils.clamp(
        Math.atan2(toCursorX, 1.15),
        -0.78,
        0.78,
      );
      const cursorFaceBlend = hasActiveCursor
        ? smoothstep(0.28, 0.78, Math.abs(toCursorX))
        : 0;
      const standHeading = THREE.MathUtils.lerp(
        cameraFaceHeading,
        sideLookHeading,
        cursorFaceBlend,
      );

      // Walk profile faces cleanly left or right (max ±60°), never backward!
      const walkHeading = THREE.MathUtils.clamp(Math.atan2(dx, 0.62), -1.04, 1.04);
      const targetHeading = THREE.MathUtils.lerp(standHeading, walkHeading, moveRamp);

      const headingErr = normalizeAngle(targetHeading - this.heading);
      const turnRate = THREE.MathUtils.lerp(6.8, 10.5, moveRamp);
      this.heading = normalizeAngle(
        this.heading + headingErr * (1 - Math.exp(-turnRate * safeDt)),
      );

      desiredSpeed = maxSpeed * moveRamp;
    } else {
      const dx = this.targetX - this.posX;
      const dz = this.targetZ - this.posZ;
      const dist = Math.hypot(dx, dz);

      if (this.roamPauseTimer > 0 && !this.hasUserWaypoint) {
        this.roamPauseTimer -= safeDt;
        const viewerHeading = hasActiveCursor
          ? THREE.MathUtils.clamp(Math.atan2(toCursorX, 1.25), -0.68, 0.68)
          : THREE.MathUtils.clamp(Math.atan2(-this.posX * 0.3, 3.4 - this.posZ), -0.5, 0.5);
        const angleErr = normalizeAngle(viewerHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-7.0 * safeDt)),
        );
        desiredSpeed = 0;

        if (this.roamPauseTimer <= 0) {
          this.pickNextRoamWaypoint();
        }
      } else if (dist > 0.10 && this.excitedEnergy < 0.45) {
        moveDirX = dx / dist;
        moveDirZ = dz / dist;
        const roamRamp = smoothstep(0.08, 0.34, dist);
        const desiredHeading = THREE.MathUtils.clamp(
          Math.atan2(dx, Math.max(0.55, dz + 0.55)),
          -1.08,
          1.08,
        );
        const angleErr = normalizeAngle(desiredHeading - this.heading);
        this.heading = normalizeAngle(
          this.heading + angleErr * (1 - Math.exp(-9.0 * safeDt)),
        );
        desiredSpeed = Math.min(maxSpeed, (dist * 2.1 + 0.25) * roamRamp);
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
    this.posX += moveDirX * this.currentSpeed * safeDt;
    this.posZ += moveDirZ * this.currentSpeed * safeDt;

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
      movementMode !== 'seated' && hasActiveCursor && !isOrbit && !this.isHoldingCursor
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
      !this.isHoldingCursor &&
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
    const holdLookYaw =
      holdAny > 0.01
        ? THREE.MathUtils.clamp(-this.heading * 0.62 + (this.holdingHand === 'left' ? 0.14 : -0.14), -0.68, 0.68)
        : 0;
    const rawLookYaw =
      holdAny > 0.5
        ? holdLookYaw
        : hasActiveCursor && !isOrbit
          ? aimLat * 0.86
          : fallbackYaw;
    const targetLookYaw = THREE.MathUtils.clamp(
      rawLookYaw * (1 - w * 0.15) + idleSway,
      -0.72,
      0.72,
    );
    this.smoothLookYaw = THREE.MathUtils.damp(this.smoothLookYaw, targetLookYaw, 14.0, safeDt);
    const totalLookYaw = this.smoothLookYaw;

    const cursorPitch =
      holdAny > 0.5
        ? -0.05 + this.grabTugStrain * 0.08
        : hasActiveCursor && !isOrbit
          ? -aimElev * 0.56
          : -this.smoothCursorY * 0.26;
    const boopRecoilPitch = -Math.sin(Math.min(1, this.noseBoopEnergy) * Math.PI) * 0.22;
    const escapeRecoilPitch = -this.escapeSurpriseEnergy * 0.18;
    const patLeanPitch = this.headPatEnergy * 0.14;
    const topRightJoyPitch = -this.topRightHappyBlend * 0.08;
    const targetLookPitch = THREE.MathUtils.clamp(
      cursorPitch -
        this.hoverBlend * 0.045 -
        this.excitedEnergy * 0.09 +
        boopRecoilPitch +
        escapeRecoilPitch +
        patLeanPitch +
        topRightJoyPitch,
      -0.58,
      0.42,
    );
    this.smoothLookPitch = THREE.MathUtils.damp(this.smoothLookPitch, targetLookPitch, 14.0, safeDt);
    const totalLookPitch = this.smoothLookPitch;

    const wave = smoothstep(0, 1, this.hiWaveBlend) * motionScale;
    const topRightJoy = this.topRightHappyBlend * motionScale;
    const patSway = this.headPatEnergy * Math.sin(this.headPatPhase) * 0.14 * motionScale;
    const tickleWiggle = this.bellyTickleEnergy * Math.sin(this.bellyTicklePhase) * 0.13 * motionScale;
    const earTilt = this.earTouchEnergy * this.earTouchSide * 0.16 * motionScale;
    const topRightTilt = topRightJoy * (-0.11 + Math.sin(this.topRightDancePhase * 0.5) * 0.055);

    const targetHeadCock = THREE.MathUtils.clamp(
      -aimLat * 0.14 * maxReach +
        -this.smoothCursorX * 0.075 * (1 - maxReach) +
        this.hoverBlend * 0.045 +
        Math.sin(elapsed * 1.4) * 0.014 * motionScale -
        wave * (0.085 + 0.04 * Math.sin(this.hiWavePhase * 0.5)) +
        this.excitedEnergy * 0.06 * Math.sin(elapsed * 9.0) +
        patSway +
        tickleWiggle +
        earTilt +
        topRightTilt,
      -0.28,
      0.28,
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
      const holdL = smoothstep(0, 1, this.holdBlendL);
      const tugStrainL = holdL * this.grabTugStrain;
      const leftWalkSwingY = -sinR * 0.24 * w * (1 - holdL * 0.85);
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

      const baseLShoulderZ = THREE.MathUtils.lerp(
        -0.06 + armBreath * 0.2 + this.excitedEnergy * 0.04,
        THREE.MathUtils.clamp(leftElev * 0.10, -0.04, 0.04),
        reachL,
      );
      const lShoulderZ = THREE.MathUtils.lerp(baseLShoulderZ, 0.02 + tugStrainL * 0.04, holdL);

      // Standing (reach=0) preserved EXACTLY as approved;
      // Holding cursor (holdL=1): arm held proudly out & forward with curled paw clutching the cursor!
      const holdLArmRz = 0.06 + Math.sin(phaseL) * 0.04 * w + this.grabPullY * tugStrainL * 0.16;
      const holdLArmRy = -0.18 + this.grabPullX * tugStrainL * 0.16;
      const holdLForeRy = 0.24 - tugStrainL * 0.12;
      const holdLForeRz = 0.14 + this.grabPullY * tugStrainL * 0.10;

      const lArmRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, reachL), 0.12, holdL);
      const lArmRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(-0.21 + leftWalkSwingY, leftReachYaw, reachL),
        holdLArmRy,
        holdL,
      );
      const lArmRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          -0.65 + armBreath + hoverLift + this.excitedEnergy * 0.08,
          leftElev,
          reachL,
        ),
        holdLArmRz,
        holdL,
      );

      const lForeRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, reachL), 0.18, holdL);
      const lForeRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          0.06 - Math.max(0, sinR) * 0.12 * w,
          0.12 - Math.max(0, -grabL) * 0.06,
          reachL,
        ),
        holdLForeRy,
        holdL,
      );
      const lForeRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, 0.12 + grabL * 0.06, reachL),
        holdLForeRz,
        holdL,
      );

      const lHandRx = THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.56, 0.0, reachL), 0.15, holdL);
      const lHandRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(-0.5, 0.04 - Math.max(0, -grabL) * 0.06, reachL),
        0.10,
        holdL,
      );
      const lHandRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.0, 0.08 + grabL * 0.06, reachL),
        0.08 + Math.sin(elapsed * 22) * 0.03 * tugStrainL,
        holdL,
      );

      applyCharacterDelta(this.leftShoulder, 0, 0, lShoulderZ, 'ZYX');
      applyCharacterDelta(this.leftArm, lArmRx, lArmRy, lArmRz, 'ZYX');
      applyCharacterDelta(this.leftForeArm, lForeRx, lForeRy, lForeRz, 'ZYX');
      applyCharacterDelta(this.leftHand, lHandRx, lHandRy, lHandRz, 'ZYX');

      // Fingers clamp tightly around the cursor when holding!
      const lFingerCurl = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(0.28, 0.04 + Math.max(0, -grabL) * 0.22, reachL),
        0.78 + tugStrainL * 0.14,
        holdL,
      );
      for (let i = 0; i < this.leftFingers.length; i++) {
        applyCharacterDelta(this.leftFingers[i], 0, -lFingerCurl, 0, 'ZYX');
      }

      // === RIGHT ARM (-X side, exact YZ-plane mirror: Rx same sign, Ry & Rz flipped!) ===
      const holdR = smoothstep(0, 1, this.holdBlendR);
      const tugStrainR = holdR * this.grabTugStrain;
      const rightReach = reachR * (1 - wave) * (1 - holdR);
      // Wide-clear wave swing: hand & fingertips stay 9-18cm clear of head/cheeks across full wave cycle
      const waveSwing = Math.sin(this.hiWavePhase);
      const waveForeFlutter = wave * waveSwing * 0.22;
      const waveHandFlutter = wave * waveSwing * 0.26;
      const rightWalkSwingY = sinL * 0.24 * w * (1 - wave) * (1 - holdR * 0.85);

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
        THREE.MathUtils.lerp(
          baseRightShoulderZ,
          THREE.MathUtils.clamp(-rightElev * 0.10, -0.04, 0.04),
          rightReach,
        ),
        -0.02 - tugStrainR * 0.04,
        holdR,
      );

      const holdRArmRz = -0.06 - Math.sin(phaseR) * 0.04 * w - this.grabPullY * tugStrainR * 0.16;
      const holdRArmRy = 0.18 + this.grabPullX * tugStrainR * 0.16;
      const holdRForeRy = -0.24 + tugStrainR * 0.12;
      const holdRForeRz = -0.14 - this.grabPullY * tugStrainR * 0.10;

      // Standing (reach=0, wave=0) preserved EXACTLY as approved;
      // Hi Wave (wave=1): arm held comfortably out & slightly forward, open palm waving completely clear of head!
      // Holding cursor (holdR=1): arm held proudly out & forward with curled paw clutching the cursor!
      const rArmRx = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach),
        0.12,
        holdR,
      );
      const rArmRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(0.21 + rightWalkSwingY, 0.14, wave),
          rightReachYaw,
          rightReach,
        ),
        holdRArmRy,
        holdR,
      );
      const rArmRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(0.65 - armBreath - hoverLift, -0.02, wave),
          -rightElev,
          rightReach,
        ),
        holdRArmRz,
        holdR,
      );

      const rForeRx = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(THREE.MathUtils.lerp(1.0, 0.0, wave), 0.0, rightReach),
        0.18,
        holdR,
      );
      const rForeRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(-0.06 + Math.max(0, sinL) * 0.12 * w, 0.06, wave),
          -0.12 + Math.max(0, -grabR) * 0.06,
          rightReach,
        ),
        holdRForeRy,
        holdR,
      );
      const rForeRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(0.0, -0.04 + waveForeFlutter, wave),
          -0.12 - grabR * 0.06,
          rightReach,
        ),
        holdRForeRz,
        holdR,
      );

      const rHandRx = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.56, 0.0, wave), 0.0, rightReach),
        0.15,
        holdR,
      );
      const rHandRy = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(0.5, 0.04, wave),
          -0.04 + Math.max(0, -grabR) * 0.06,
          rightReach,
        ),
        -0.10,
        holdR,
      );
      const rHandRz = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(0.0, -0.05 + waveHandFlutter, wave),
          -0.08 - grabR * 0.06,
          rightReach,
        ),
        -0.08 - Math.sin(elapsed * 22) * 0.03 * tugStrainR,
        holdR,
      );

      applyCharacterDelta(this.rightShoulder, 0, 0, rShoulderZ, 'ZYX');
      applyCharacterDelta(this.rightArm, rArmRx, rArmRy, rArmRz, 'ZYX');
      applyCharacterDelta(this.rightForeArm, rForeRx, rForeRy, rForeRz, 'ZYX');
      applyCharacterDelta(this.rightHand, rHandRx, rHandRy, rHandRz, 'ZYX');

      const rFingerCurl = THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(
          0.28 * (1 - wave) + 0.02 * wave,
          0.04 + Math.max(0, -grabR) * 0.24,
          rightReach,
        ),
        0.78 + tugStrainR * 0.14,
        holdR,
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

    const tickleRootYaw = this.bellyTickleEnergy * Math.sin(this.bellyTicklePhase) * 0.11 * motionScale;
    const topRightBounce =
      topRightJoy * Math.abs(Math.sin(this.topRightDancePhase * 0.5)) * 0.038;

    this.rootGroup.position.x = this.posX;
    this.rootGroup.position.z = this.posZ;
    this.rootGroup.rotation.y = this.heading + idleYawOffset + this.spinImpulse * 0.28 + tickleRootYaw;
    this.rootGroup.rotation.x = 0.035 * w + reachSpinePitch * 0.12 - this.noseBoopEnergy * 0.06;
    this.rootGroup.rotation.z = hipRoll * 0.35 + this.bellyTickleEnergy * Math.sin(this.bellyTicklePhase) * 0.045 * motionScale;

    const liftY =
      Math.max(0, this.bouncePos * 0.16) +
      stepBob +
      airHopLift +
      topRightBounce +
      this.hoverBlend * 0.012 * motionScale;
    this.rootGroup.position.y = this.baseRootY + liftY;

    const patSquash = this.headPatEnergy * 0.028 * motionScale;
    const stretch =
      1 + (this.bouncePos * 0.04 + stepBob * 0.3 + airHopLift * 0.35 + topRightBounce * 0.45) * motionScale - patSquash;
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
      this.earTouchEnergy > 0.22
        ? this.earTouchSide * 0.72
        : wave > 0.25
          ? Math.sin(this.hiWavePhase * 0.5) * 0.12
          : hasActiveCursor && !isOrbit
            ? THREE.MathUtils.clamp(aimLat * 1.15, -1, 1)
            : THREE.MathUtils.clamp(this.smoothCursorX * 0.65 + Math.sin(elapsed * 0.7) * 0.12, -0.85, 0.85);
    const rawEyeY =
      this.earTouchEnergy > 0.22
        ? 0.42
        : this.noseBoopEnergy > 0.3
          ? -0.28
          : wave > 0.25
            ? 0.14
            : hasActiveCursor && !isOrbit
              ? THREE.MathUtils.clamp(aimElev * 0.95, -0.85, 0.95)
              : THREE.MathUtils.clamp(this.smoothCursorY * 0.5 + Math.sin(elapsed * 0.55) * 0.08, -0.7, 0.75);
    this.smoothEyeLookX = THREE.MathUtils.damp(this.smoothEyeLookX, rawEyeX * motionScale, 15.0, safeDt);
    this.smoothEyeLookY = THREE.MathUtils.damp(this.smoothEyeLookY, rawEyeY * motionScale, 15.0, safeDt);

    // Expressive eyebrows: lift happily on top-right joy, Hi wave, nose boop, cursor grab, bounce, or tickle; tilt on ear touch!
    const joyBoost = Math.max(
      wave * 0.9,
      this.excitedEnergy * 1.0,
      topRightJoy * 0.96,
      this.bellyTickleEnergy * 0.95,
      holdAny * 0.85,
    );
    const playBoost = Math.max(maxReach * 0.65, this.airHopBlend * 0.85, this.hoverBlend * 0.55);
    const targetBrowRaise = THREE.MathUtils.clamp(
      0.06 +
        joyBoost * 0.82 +
        this.noseBoopEnergy * 0.92 +
        this.escapeSurpriseEnergy * 0.95 +
        holdAny * this.grabTugStrain * 0.28 +
        playBoost * 0.34 -
        this.headPatEnergy * 0.14 +
        this.smoothEyeLookY * 0.18 +
        Math.sin(elapsed * 1.35) * 0.04 * motionScale,
      -0.35,
      1.0,
    );
    const cheekyHoldTilt = holdAny * (this.holdingHand === 'left' ? 0.42 : -0.42);
    const targetBrowTilt = THREE.MathUtils.clamp(
      (hasActiveCursor && !isOrbit ? aimLat * 0.55 : 0) +
        wave * 0.28 +
        cheekyHoldTilt +
        this.earTouchEnergy * this.earTouchSide * 0.72 +
        Math.sin(elapsed * 0.85) * 0.08 * (1 - w),
      -0.88,
      0.88,
    );
    this.smoothBrowRaise = THREE.MathUtils.damp(this.smoothBrowRaise, targetBrowRaise, 10.5, safeDt);
    this.smoothBrowTilt = THREE.MathUtils.damp(this.smoothBrowTilt, targetBrowTilt, 9.5, safeDt);

    // Happy smile-squint curves lower eyelids gently upward during head-pat bliss, top-right joy, cheeky runaway, tickle & bounce!
    const targetHappySquint = THREE.MathUtils.clamp(
      Math.max(
        wave * 0.36 + this.excitedEnergy * 0.52 + this.hoverBlend * 0.14,
        this.headPatEnergy * 0.86,
        topRightJoy * 0.58,
        this.bellyTickleEnergy * 0.68,
        holdAny * (0.44 - this.grabTugStrain * 0.22),
      ) * (1 - this.escapeSurpriseEnergy * 0.85),
      0,
      0.86,
    );
    this.smoothHappySquint = THREE.MathUtils.damp(
      this.smoothHappySquint,
      targetHappySquint * motionScale,
      9.0,
      safeDt,
    );

    // Dynamic mouth: warm soft smile at idle -> bright joyful open grin on top-right joy, runaway grab, tickle, wave, or playful chase!
    const targetSmile = THREE.MathUtils.clamp(
      (0.42 +
        joyBoost * 0.58 +
        this.headPatEnergy * 0.44 +
        this.noseBoopEnergy * 0.24 +
        this.hoverBlend * 0.30 +
        maxReach * 0.24 +
        this.airHopBlend * 0.22 +
        Math.sin(elapsed * 1.1) * 0.04) *
        (1 - this.escapeSurpriseEnergy * 0.52),
      0.2,
      1.0,
    );
    const targetMouthOpen = THREE.MathUtils.clamp(
      0.16 +
        wave * 0.72 +
        this.excitedEnergy * 0.84 +
        topRightJoy * 0.78 +
        this.bellyTickleEnergy * 0.88 +
        holdAny * (0.64 - this.grabTugStrain * 0.24) +
        this.escapeSurpriseEnergy * 0.55 +
        this.hoverBlend * 0.28 +
        maxReach * 0.34 +
        this.airHopBlend * 0.42 -
        this.headPatEnergy * 0.22 +
        Math.max(0, Math.sin(elapsed * 1.5)) * 0.06,
      0.0,
      1.0,
    );
    this.smoothSmile = THREE.MathUtils.damp(this.smoothSmile, targetSmile, 8.5, safeDt);
    this.smoothMouthOpen = THREE.MathUtils.damp(this.smoothMouthOpen, targetMouthOpen, 9.5, safeDt);

    // Soft rosy cheek blush on head-pat, nose-boop, belly-tickle, ear-touch, runaway mischief, or top-right joy!
    const targetBlush = THREE.MathUtils.clamp(
      Math.max(
        this.headPatEnergy * 0.84,
        this.noseBoopEnergy * 0.88,
        this.bellyTickleEnergy * 0.76,
        topRightJoy * 0.64,
        holdAny * 0.52,
        this.earTouchEnergy * 0.42,
      ),
      0,
      1,
    );
    this.smoothBlush = THREE.MathUtils.damp(this.smoothBlush, targetBlush, 6.5, safeDt);

    // 8. Realistic Coupled Second-Order Spring-Damper 3D Ear Physics (Inertial Jiggle, Twitches & Moods)
    const invDt = safeDt > 0.0001 ? 1 / safeDt : 60;
    const liftVelY = THREE.MathUtils.clamp((liftY - this.prevLiftY) * invDt, -4.5, 4.5);
    const liftAccY = THREE.MathUtils.clamp((liftVelY - this.prevLiftVelY) * invDt, -28, 28);
    const headYawVel = THREE.MathUtils.clamp(
      normalizeAngle(totalLookYaw - this.prevLookYaw + (this.heading - this.prevHeading)) * invDt,
      -8,
      8,
    );
    const headCockVel = THREE.MathUtils.clamp((headCock - this.prevHeadCock) * invDt, -6, 6);

    this.prevLiftY = liftY;
    this.prevLiftVelY = liftVelY;
    this.prevLookYaw = totalLookYaw;
    this.prevHeadCock = headCock;
    this.prevHeading = this.heading;

    // Spontaneous realistic koala ear twitches every 2.8–6.2 seconds
    this.earTwitchTimer -= safeDt;
    if (this.earTwitchTimer <= 0 && !reducedMotion) {
      this.earTwitchTimer = 2.8 + Math.random() * 3.4;
      const roll = Math.random();
      if (roll < 0.42) {
        // Quick cute left-ear twitch
        this.earLFlapVel += 2.6 + Math.random() * 1.4;
        this.earLTwistVel += 1.8;
      } else if (roll < 0.84) {
        // Quick cute right-ear twitch
        this.earRFlapVel += 2.6 + Math.random() * 1.4;
        this.earRTwistVel += 1.8;
      } else {
        // Both ears perk curiously together
        this.earLFlapVel += 2.1;
        this.earRFlapVel += 2.1;
        this.earLTwistVel += 1.5;
        this.earRTwistVel += 1.5;
      }
    }

    // Target rest posture for each ear based on mood, alertness, top-right joy & tactile state
    const subtleBreathEar = Math.sin(elapsed * 2.1 - 0.6) * 0.028 * motionScale;
    const topRightEarBounce = topRightJoy * (0.19 + Math.sin(this.topRightDancePhase) * 0.085);
    const tickleEarWave = this.bellyTickleEnergy * Math.sin(this.bellyTicklePhase) * 0.18 * motionScale;

    // Listening swivel: ear on the side of the cursor perks gently forward!
    const listenLeft = hasActiveCursor && !isOrbit ? smoothstep(-0.15, 0.55, aimLat) * 0.16 : 0;
    const listenRight = hasActiveCursor && !isOrbit ? smoothstep(-0.15, 0.55, -aimLat) * 0.16 : 0;

    const moodPerk =
      wave * 0.14 +
      this.noseBoopEnergy * 0.22 +
      this.excitedEnergy * 0.10 +
      this.airHopBlend * 0.14 +
      holdAny * (0.18 - this.grabTugStrain * 0.26) +
      topRightEarBounce;
    const cozyDroop = this.headPatEnergy * 0.24 + this.escapeSurpriseEnergy * 0.18;

    const targetLFlap = THREE.MathUtils.clamp(
      (subtleBreathEar + moodPerk - cozyDroop + listenLeft * 0.45 + tickleEarWave) * motionScale,
      -0.36,
      0.34,
    );
    const targetRFlap = THREE.MathUtils.clamp(
      (subtleBreathEar + moodPerk - cozyDroop + listenRight * 0.45 - tickleEarWave) * motionScale,
      -0.36,
      0.34,
    );

    const targetLTwist = THREE.MathUtils.clamp(
      (listenLeft +
        wave * 0.12 +
        topRightJoy * 0.18 +
        this.noseBoopEnergy * 0.15 -
        this.headPatEnergy * 0.20 -
        w * 0.08) *
        motionScale,
      -0.32,
      0.36,
    );
    const targetRTwist = THREE.MathUtils.clamp(
      (listenRight +
        wave * 0.12 +
        topRightJoy * 0.18 +
        this.noseBoopEnergy * 0.15 -
        this.headPatEnergy * 0.20 -
        w * 0.08) *
        motionScale,
      -0.32,
      0.36,
    );

    const targetLPitch = THREE.MathUtils.clamp(
      (-totalLookPitch * 0.14 + this.headPatEnergy * 0.10) * motionScale,
      -0.20,
      0.20,
    );
    const targetRPitch = THREE.MathUtils.clamp(
      (-totalLookPitch * 0.14 + this.headPatEnergy * 0.10) * motionScale,
      -0.20,
      0.20,
    );

    // Inertial secondary impulses: vertical acceleration causes ears to flop/rebound; head yaw trails ears softly!
    const inertialFlap = -liftAccY * 0.24 * motionScale;
    const inertialCockL = -headCockVel * 0.85 * motionScale;
    const inertialCockR = headCockVel * 0.85 * motionScale;
    const inertialTwistL = headYawVel * 0.95 * motionScale;
    const inertialTwistR = -headYawVel * 0.95 * motionScale;
    const inertialPitch = -liftVelY * 0.42 * motionScale;

    // Second-order plush spring-damper integration (natural soft bounce with gentle overshoot)
    const kFlap = 128;
    const dFlap = 11.2;
    const kTwist = 110;
    const dTwist = 11.8;
    const kPitch = 96;
    const dPitch = 11.0;

    this.earLFlapVel += ((targetLFlap - this.earLFlap) * kFlap - this.earLFlapVel * dFlap + inertialFlap + inertialCockL) * safeDt;
    this.earLFlap = THREE.MathUtils.clamp(this.earLFlap + this.earLFlapVel * safeDt, -0.44, 0.40);

    this.earRFlapVel += ((targetRFlap - this.earRFlap) * kFlap - this.earRFlapVel * dFlap + inertialFlap + inertialCockR) * safeDt;
    this.earRFlap = THREE.MathUtils.clamp(this.earRFlap + this.earRFlapVel * safeDt, -0.44, 0.40);

    this.earLTwistVel += ((targetLTwist - this.earLTwist) * kTwist - this.earLTwistVel * dTwist + inertialTwistL) * safeDt;
    this.earLTwist = THREE.MathUtils.clamp(this.earLTwist + this.earLTwistVel * safeDt, -0.38, 0.42);

    this.earRTwistVel += ((targetRTwist - this.earRTwist) * kTwist - this.earRTwistVel * dTwist + inertialTwistR) * safeDt;
    this.earRTwist = THREE.MathUtils.clamp(this.earRTwist + this.earRTwistVel * safeDt, -0.38, 0.42);

    this.earLPitchVel += ((targetLPitch - this.earLPitch) * kPitch - this.earLPitchVel * dPitch + inertialPitch) * safeDt;
    this.earLPitch = THREE.MathUtils.clamp(this.earLPitch + this.earLPitchVel * safeDt, -0.24, 0.24);

    this.earRPitchVel += ((targetRPitch - this.earRPitch) * kPitch - this.earRPitchVel * dPitch + inertialPitch) * safeDt;
    this.earRPitch = THREE.MathUtils.clamp(this.earRPitch + this.earRPitchVel * safeDt, -0.24, 0.24);

    this.expressionOut.blink = blinkVal;
    this.expressionOut.happySquint = this.smoothHappySquint;
    this.expressionOut.eyeLookX = this.smoothEyeLookX;
    this.expressionOut.eyeLookY = this.smoothEyeLookY;
    this.expressionOut.browRaise = this.smoothBrowRaise;
    this.expressionOut.browTilt = this.smoothBrowTilt;
    this.expressionOut.smile = this.smoothSmile;
    this.expressionOut.mouthOpen = this.smoothMouthOpen;
    this.expressionOut.blush = this.smoothBlush;

    this.earsOut.leftFlap = this.earLFlap;
    this.earsOut.leftTwist = this.earLTwist;
    this.earsOut.leftPitch = this.earLPitch;
    this.earsOut.rightFlap = this.earRFlap;
    this.earsOut.rightTwist = this.earRTwist;
    this.earsOut.rightPitch = this.earRPitch;

    // 9. Real-Time Full-Body Plush Fur Physics (linear inertia, wind drag, hop puff, angular whip & touch ripples)
    const worldVelX = THREE.MathUtils.clamp((this.posX - this.prevPosX) * invDt, -4.5, 4.5);
    const worldVelZ = THREE.MathUtils.clamp((this.posZ - this.prevPosZ) * invDt, -4.5, 4.5);
    this.prevPosX = this.posX;
    this.prevPosZ = this.posZ;

    // Rotate world velocity into character-local frame (+X character-left, +Z forward)
    const localVelX = worldVelX * cosH - worldVelZ * sinH;
    const localVelZ = worldVelX * sinH + worldVelZ * cosH;
    const localAccX = THREE.MathUtils.clamp((localVelX - this.prevLocalVelX) * invDt, -26, 26);
    const localAccZ = THREE.MathUtils.clamp((localVelZ - this.prevLocalVelZ) * invDt, -26, 26);
    this.prevLocalVelX = localVelX;
    this.prevLocalVelZ = localVelZ;

    // Soft hair trail opposite movement velocity + snappy overshoot from acceleration
    const targetFurX = THREE.MathUtils.clamp(-localVelX * 0.28 * motionScale, -0.85, 0.85);
    const targetFurY = THREE.MathUtils.clamp(-liftVelY * 0.24 * motionScale - this.headPatEnergy * 0.22, -0.85, 0.65);
    const targetFurZ = THREE.MathUtils.clamp(-localVelZ * 0.28 * motionScale, -0.85, 0.85);
    const targetPuff = THREE.MathUtils.clamp(
      (this.noseBoopEnergy * 0.55 +
        this.airHopBlend * 0.26 +
        this.excitedEnergy * 0.22 -
        this.headPatEnergy * 0.42) *
        motionScale,
      -0.65,
      0.85,
    );
    const targetWind = THREE.MathUtils.clamp((Math.hypot(localVelX, localVelZ) / 2.2) * motionScale, 0, 1);

    // Second-order damped spring dynamics (soft silky hair settles gracefully without jitter!)
    const kFur = 112;
    const dFur = 10.2;
    this.furSwayXVel += ((targetFurX - this.furSwayX) * kFur - this.furSwayXVel * dFur - localAccX * 0.16 * motionScale) * safeDt;
    this.furSwayX = THREE.MathUtils.clamp(this.furSwayX + this.furSwayXVel * safeDt, -1.0, 1.0);

    this.furSwayYVel += ((targetFurY - this.furSwayY) * kFur - this.furSwayYVel * dFur - liftAccY * 0.16 * motionScale) * safeDt;
    this.furSwayY = THREE.MathUtils.clamp(this.furSwayY + this.furSwayYVel * safeDt, -1.0, 1.0);

    this.furSwayZVel += ((targetFurZ - this.furSwayZ) * kFur - this.furSwayZVel * dFur - localAccZ * 0.16 * motionScale) * safeDt;
    this.furSwayZ = THREE.MathUtils.clamp(this.furSwayZ + this.furSwayZVel * safeDt, -1.0, 1.0);

    this.furPuffVel += ((targetPuff - this.furPuff) * 96 - this.furPuffVel * 9.6) * safeDt;
    this.furPuff = THREE.MathUtils.clamp(this.furPuff + this.furPuffVel * safeDt, -0.85, 1.0);

    this.furAngYawVel += ((THREE.MathUtils.clamp(-headYawVel * 0.22 * motionScale, -0.9, 0.9) - this.furAngYaw) * 105 - this.furAngYawVel * 10.8) * safeDt;
    this.furAngYaw = THREE.MathUtils.clamp(this.furAngYaw + this.furAngYawVel * safeDt, -1.0, 1.0);

    this.furAngCockVel += ((THREE.MathUtils.clamp(-headCockVel * 0.24 * motionScale, -0.9, 0.9) - this.furAngCock) * 105 - this.furAngCockVel * 10.8) * safeDt;
    this.furAngCock = THREE.MathUtils.clamp(this.furAngCock + this.furAngCockVel * safeDt, -1.0, 1.0);

    this.furWind = THREE.MathUtils.damp(this.furWind, targetWind, 6.5, safeDt);

    // Localized touch/petting/tickle wave ripple decaying smoothly over time
    if (this.furRippleAmp > 0.004) {
      this.furRipplePhase += safeDt * 18.0;
      this.furRippleAmp = THREE.MathUtils.damp(this.furRippleAmp, 0, 2.8, safeDt);
    } else {
      this.furRippleAmp = 0;
    }

    this.furPhysicsOut.swayX = this.furSwayX;
    this.furPhysicsOut.swayY = this.furSwayY;
    this.furPhysicsOut.swayZ = this.furSwayZ;
    this.furPhysicsOut.angYawVel = this.furAngYaw;
    this.furPhysicsOut.angCockVel = this.furAngCock;
    this.furPhysicsOut.puff = this.furPuff;
    this.furPhysicsOut.wind = this.furWind;
    this.furPhysicsOut.rippleAmp = this.furRippleAmp * motionScale;
    this.furPhysicsOut.ripplePhase = this.furRipplePhase;
    this.furPhysicsOut.rippleSideX = this.furRippleSideX;
    this.furPhysicsOut.rippleHeightY = this.furRippleHeightY;

    return {
      excited: Math.max(this.excitedEnergy, topRightJoy * 0.65, holdAny * 0.55),
      hoverBlend: this.hoverBlend,
      walkBlend: this.walkBlend,
      worldX: this.posX,
      worldZ: this.posZ,
      liftY,
      heading: this.heading,
      isHoldingCursor: this.isHoldingCursor,
      holdingHand: this.holdingHand,
      expression: this.expressionOut,
      ears: this.earsOut,
      furPhysics: this.furPhysicsOut,
    };
  }
}
