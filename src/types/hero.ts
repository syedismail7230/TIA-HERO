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


