export type InteractionMode = 'follow' | 'magnetic' | 'orbit';

export type MovementMode = 'roam' | 'chase' | 'seated';

export interface LoadState {
  status: 'loading' | 'ready' | 'error';
  progress: number;
  errorMessage?: string;
}

export interface FaceExpressionState {
  blink: number;
  happySquint: number;
  eyeLookX: number;
  eyeLookY: number;
  browRaise: number;
  browTilt: number;
  smile: number;
  mouthOpen: number;
}
