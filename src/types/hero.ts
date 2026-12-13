export type InteractionMode = 'follow' | 'magnetic' | 'orbit';

export type MovementMode = 'roam' | 'chase' | 'seated';

export interface LoadState {
  status: 'loading' | 'ready' | 'error';
  progress: number;
  errorMessage?: string;
}
