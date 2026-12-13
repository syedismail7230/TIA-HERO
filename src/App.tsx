import { useCallback, useEffect, useMemo, useState } from 'react';
import { TiaHeroCanvas } from './scene/TiaHeroCanvas';
import type {
  InteractionMode,
  LoadState,
  MovementMode,
} from './types/hero';

interface EmbedConfig {
  isEmbed: boolean;
  transparentBg: boolean;
  customBg: string | null;
  showStrip: boolean;
  headlineText: string | null;
  initialMode: MovementMode;
  initialInteraction: InteractionMode;
}

const DEFAULT_HEADLINE = 'Chase your dreams with us';

function parseEmbedConfig(): EmbedConfig {
  if (typeof window === 'undefined') {
    return {
      isEmbed: false,
      transparentBg: false,
      customBg: null,
      showStrip: true,
      headlineText: DEFAULT_HEADLINE,
      initialMode: 'chase',
      initialInteraction: 'follow',
    };
  }
  const params = new URLSearchParams(window.location.search);
  const embedParam = params.get('embed');
  const isEmbed = embedParam === '1' || embedParam === 'true';

  const bgParam = (params.get('bg') || '').trim().toLowerCase();
  const transparentBg =
    bgParam === 'transparent' || (isEmbed && bgParam === '');
  const hexMatch = bgParam.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  const customBg =
    !transparentBg && bgParam !== 'white' && hexMatch ? `#${hexMatch[1]}` : null;

  const modeParam = (params.get('mode') || '').trim().toLowerCase();
  let initialMode: MovementMode = 'chase';
  if (modeParam === 'roam') initialMode = 'roam';
  else if (modeParam === 'stand' || modeParam === 'seated') initialMode = 'seated';

  const orbitParam = params.get('orbit');
  const initialInteraction: InteractionMode =
    orbitParam === '1' || orbitParam === 'true' ? 'orbit' : 'follow';

  const stripParam = params.get('strip');
  const showStrip = isEmbed
    ? stripParam === '1' || stripParam === 'true'
    : stripParam !== '0' && stripParam !== 'false';

  const headlineParam = params.get('headline');
  const textParam = params.get('text');
  const headlineText =
    headlineParam === '0' || headlineParam === 'false'
      ? null
      : textParam && textParam.trim().length > 0
        ? textParam.trim()
        : DEFAULT_HEADLINE;

  return {
    isEmbed,
    transparentBg,
    customBg,
    showStrip,
    headlineText,
    initialMode,
    initialInteraction,
  };
}

export default function App() {
  const embedConfig = useMemo(() => parseEmbedConfig(), []);

  const [interactionMode] = useState<InteractionMode>(
    embedConfig.initialInteraction,
  );
  const [movementMode, setMovementMode] = useState<MovementMode>(
    embedConfig.initialMode,
  );

  const [greetSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>({
    status: 'loading',
    progress: 0,
  });

  // Sync transparent document root background when embedded with bg=transparent
  useEffect(() => {
    const htmlEl = document.documentElement;
    if (embedConfig.transparentBg) {
      htmlEl.classList.add('embed-transparent');
    } else {
      htmlEl.classList.remove('embed-transparent');
    }
    return () => {
      htmlEl.classList.remove('embed-transparent');
    };
  }, [embedConfig.transparentBg]);

  // Keyboard shortcut: R resets pose/position
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        setResetSignal((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleFloorWalkClick = useCallback(() => {
    setMovementMode((prev) => (prev === 'seated' ? 'roam' : prev));
  }, []);

  const handleHoverChange = useCallback(() => {
    // Cursor feedback handled directly on WebGL canvas
  }, []);

  const mainBgClass = embedConfig.transparentBg
    ? 'bg-transparent'
    : 'bg-white';

  return (
    <main
      className={`relative h-screen w-screen overflow-hidden select-none ${mainBgClass}`}
      style={
        embedConfig.customBg ? { backgroundColor: embedConfig.customBg } : undefined
      }
    >
      {/* Bold Hero Headline Layered Directly Behind the Transparent 3D Koala */}
      {embedConfig.headlineText && (
        <div
          className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center px-6"
          aria-hidden="false"
        >
          <h1 className="-translate-y-[8vh] text-center font-sans text-[clamp(2.2rem,6.8vw,6.2rem)] leading-none font-bold tracking-[-0.025em] text-[#0A6CFF] select-none sm:whitespace-nowrap">
            {embedConfig.headlineText}
          </h1>
        </div>
      )}

      {/* Full-Viewport Interactive 3D Stage */}
      <TiaHeroCanvas
        interactionMode={interactionMode}
        movementMode={movementMode}
        greetSignal={greetSignal}
        resetSignal={resetSignal}
        onLoadStateChange={setLoadState}
        onHoverChange={handleHoverChange}
        onFloorWalkClick={handleFloorWalkClick}
      />

      {/* Minimalist Bottom Value Strip (hidden automatically in clean ?embed=1 hero mode) */}
      {embedConfig.showStrip && (
        <footer className="pointer-events-none fixed inset-x-0 bottom-7 z-10 flex justify-center px-4 md:bottom-9">
          <div className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-md bg-[#F4F7FC] px-4 py-2 text-[12px] font-medium tracking-[-0.005em] text-[#5B7090] md:text-[13px]">
            <span className="whitespace-nowrap">Audience Authenticity</span>
            <span className="text-[#C2CFE3]" aria-hidden="true">
              ·
            </span>
            <span className="whitespace-nowrap">Deterministic 5% Milestone Vault</span>
            <span className="text-[#C2CFE3]" aria-hidden="true">
              ·
            </span>
            <span className="whitespace-nowrap">Instant Settlements</span>
          </div>
        </footer>
      )}

      {/* Clean Loading State (transparent-safe when embedded) */}
      {loadState.status !== 'ready' && (
        <div
          className={`fixed inset-0 z-30 flex items-center justify-center ${
            embedConfig.transparentBg ? 'bg-transparent' : 'bg-white'
          }`}
          role="status"
          aria-live="polite"
        >
          {loadState.status === 'loading' ? (
            <div className="flex w-52 flex-col items-center gap-3">
              <div className="h-1 w-full overflow-hidden rounded-full bg-slate-200/70">
                <div
                  className="h-full origin-left bg-[#2A5CB0] transition-transform duration-150 ease-out"
                  style={{
                    transform: `scaleX(${Math.max(0.06, loadState.progress / 100)})`,
                  }}
                />
              </div>
              <span className="font-mono-tabular text-xs text-slate-400">
                {loadState.progress}%
              </span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <p className="text-sm text-slate-600">
                {loadState.errorMessage || 'Failed to load 3D model.'}
              </p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}

