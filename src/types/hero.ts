export type InteractionMode = 'follow' | 'magnetic' | 'orbit';

export type MovementMode = 'roam' | 'chase' | 'seated';

export interface LoadState {
  status: 'loading' | 'ready' | 'error';
  progress: number;
  errorMessage?: string;
}

export type InteractionZone = 'leftEar' | 'rightEar' | 'nose' | 'crown' | 'belly' | 'body';

export interface FaceExpressionState {
  blink: number;
  happySquint: number;
  eyeLookX: number;
  eyeLookY: number;
  browRaise: number;
  browTilt: number;
  smile: number;
  mouthOpen: number;
  blush: number;
}

export interface EarMotionState {
  leftFlap: number;
  leftTwist: number;
  leftPitch: number;
  rightFlap: number;
  rightTwist: number;
  rightPitch: number;
}

export interface CursorGrabState {
  grabbed: boolean;
  screenX: number;
  screenY: number;
  strain: number;
  pullX: number;
  pullY: number;
}

export interface FurPhysicsState {
  /** Local-frame inertial hair sway vector (+X left, +Y up, +Z forward) */
  swayX: number;
  swayY: number;
  swayZ: number;
  /** Angular lag impulse from head yaw & cock speed (whips ear/cheek fur outward) */
  angYawVel: number;
  angCockVel: number;
  /** Radial fluff puff (+1 on boop/hop apex, negative compresses gently during head-pat) */
  puff: number;
  /** Running wind-drag intensity (0..1) */
  wind: number;
  /** Interactive touch/petting ripple wave amplitude & phase */
  rippleAmp: number;
  ripplePhase: number;
  /** Focus point of active touch ripple in bind-space (+X left, +Y up) */
  rippleSideX: number;
  rippleHeightY: number;
}
