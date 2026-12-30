import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TiaHeroCanvas } from './scene/TiaHeroCanvas';
import type {
  CursorGrabState,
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
const CURSOR_SIZE = 34;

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

  // Zero-lag GPU-accelerated custom cursor (/cursor.png) state stored in refs
  const cursorElRef = useRef<HTMLImageElement | null>(null);
  const cursorStateRef = useRef({
    x: -100,
    y: -100,
    visible: false,
    hoveringChar: false,
    pressed: false,
    grabbed: false,
    grabX: -100,
    grabY: -100,
    strain: 0,
    pullX: 0,
    pullY: 0,
  });

  const syncCursorTransform = useCallback(() => {
    const el = cursorElRef.current;
    if (!el) return;
    const s = cursorStateRef.current;
    const half = CURSOR_SIZE * 0.5;
    if (s.grabbed) {
      // Lock cursor visual tightly inside his closed paw with subtle elastic tug resistance
      const wobble = s.strain > 0.12 ? Math.sin(performance.now() * 0.06) * s.strain * 2.4 : 0;
      const tugOffsetX = s.pullX * s.strain * 9 + wobble;
      const tugOffsetY = s.pullY * s.strain * 9 - wobble * 0.5;
      const drawX = s.grabX + tugOffsetX;
      const drawY = s.grabY + tugOffsetY;
      const rotDeg = s.pullX * s.strain * 14 + wobble * 2.0;
      const scale = 0.88 + s.strain * 0.08;
      el.style.opacity = '1';
      el.style.transform = `translate3d(${drawX - half}px, ${drawY - half}px, 0) scale(${scale}) rotate(${rotDeg.toFixed(1)}deg)`;
      return;
    }
    const scale = s.pressed ? 0.86 : s.hoveringChar ? 1.14 : 1.0;
    el.style.opacity = s.visible ? '1' : '0';
    el.style.transform = `translate3d(${s.x - half}px, ${s.y - half}px, 0) scale(${scale})`;
  }, []);

  useEffect(() => {
    const finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
    const isMobileView = () => window.innerWidth < 768 || !finePointerQuery.matches;

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || isMobileView()) {
        cursorStateRef.current.visible = false;
        syncCursorTransform();
        return;
      }
      cursorStateRef.current.x = e.clientX;
      cursorStateRef.current.y = e.clientY;
      cursorStateRef.current.visible = true;
      syncCursorTransform();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || isMobileView()) return;
      cursorStateRef.current.pressed = true;
      syncCursorTransform();
    };

    const onPointerUp = () => {
      if (!cursorStateRef.current.pressed) return;
      cursorStateRef.current.pressed = false;
      syncCursorTransform();
    };

    const hideCursor = () => {
      cursorStateRef.current.pressed = false;
      if (cursorStateRef.current.grabbed) {
        syncCursorTransform();
        return;
      }
      cursorStateRef.current.visible = false;
      syncCursorTransform();
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    document.addEventListener('pointerleave', hideCursor);
    window.addEventListener('blur', hideCursor);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointerleave', hideCursor);
      window.removeEventListener('blur', hideCursor);
    };
  }, [syncCursorTransform]);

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

  const handleHoverChange = useCallback(
    (hovering: boolean) => {
      cursorStateRef.current.hoveringChar = hovering;
      syncCursorTransform();
    },
    [syncCursorTransform],
  );

  const handleCursorGrabFrame = useCallback(
    (state: CursorGrabState) => {
      const s = cursorStateRef.current;
      s.grabbed = state.grabbed;
      s.grabX = state.screenX;
      s.grabY = state.screenY;
      s.strain = state.strain;
      s.pullX = state.pullX;
      s.pullY = state.pullY;
      syncCursorTransform();
    },
    [syncCursorTransform],
  );

  const mainBgClass = embedConfig.transparentBg
    ? 'bg-transparent'
    : 'bg-white';

  return (
    <main
      className={`custom-cursor-stage relative h-screen w-full overflow-hidden supports-[height:100dvh]:h-[100dvh] select-none ${mainBgClass}`}
      style={
        embedConfig.customBg ? { backgroundColor: embedConfig.customBg } : undefined
      }
    >
      {/* Bold Hero Headline Layered Directly Behind the Transparent 3D Koala */}
      {embedConfig.headlineText && loadState.status === 'ready' && (
        <div
          className="pointer-events-none absolute inset-x-0 top-[9%] z-0 flex justify-center px-5 sm:inset-0 sm:top-0 sm:items-center sm:px-6"
          aria-hidden="false"
        >
          <h1 className="max-w-[13ch] text-center font-sans text-[clamp(1.85rem,6.8vw,6.2rem)] leading-[1.08] font-bold tracking-[-0.025em] text-[#0A6CFF] [text-wrap:balance] select-none sm:max-w-none sm:-translate-y-[8vh] sm:leading-none sm:whitespace-nowrap">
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
        onCursorGrabFrame={handleCursorGrabFrame}
      />

      {/* Minimalist Bottom Value Strip (hidden automatically in clean ?embed=1 hero mode) */}
      {embedConfig.showStrip && (
        <footer className="pointer-events-none fixed inset-x-0 bottom-5 z-10 flex justify-center px-4 sm:bottom-7 md:bottom-9">
          <div className="pointer-events-auto inline-flex max-w-full flex-col items-center justify-center gap-x-3 gap-y-1.5 rounded-md bg-[#F4F7FC] px-4 py-2.5 text-center text-[12px] font-medium tracking-[-0.005em] text-[#5B7090] sm:flex-row sm:flex-wrap sm:gap-y-1 sm:py-2 md:text-[13px]">
            <span className="whitespace-nowrap">Audience Authenticity</span>
            <span className="hidden text-[#C2CFE3] sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="whitespace-nowrap">Deterministic 5% Milestone Vault</span>
            <span className="hidden text-[#C2CFE3] sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="whitespace-nowrap">Instant Settlements</span>
          </div>
        </footer>
      )}

      {/* Custom Brand Cursor (./cursor.png) */}
      <img
        ref={cursorElRef}
        src="./cursor.png"
        alt=""
        aria-hidden="true"
        draggable={false}
        width={CURSOR_SIZE}
        height={CURSOR_SIZE}
        className="pointer-events-none fixed left-0 top-0 z-50 h-[34px] w-[34px] select-none opacity-0 transition-opacity duration-100 will-change-transform"
        style={{ transform: 'translate3d(-100px, -100px, 0)' }}
      />

      {/* Animated Brand Preloader (./preloader.gif) with silky fade-out */}
      <div
        className={`fixed inset-0 z-30 flex items-center justify-center transition-opacity duration-250 ease-out ${
          embedConfig.transparentBg ? 'bg-transparent' : 'bg-white'
        } ${
          loadState.status === 'ready'
            ? 'pointer-events-none opacity-0'
            : 'opacity-100'
        }`}
        role="status"
        aria-live="polite"
        aria-hidden={loadState.status === 'ready'}
      >
        {loadState.status === 'error' ? (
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
        ) : (
          <img
            src="./preloader.gif"
            alt="Loading..."
            draggable={false}
            className={`h-auto w-64 max-w-[75vw] select-none sm:w-80 ${
              embedConfig.transparentBg ? 'mix-blend-multiply' : ''
            }`}
          />
        )}
      </div>
    </main>
  );
}

