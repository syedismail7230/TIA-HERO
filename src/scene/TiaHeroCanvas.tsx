import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { attachPlushFurSystem, type FurSystemHandle } from './furSystem';
import { TiaRigController } from './rigController';
import { StudioStage } from './studioStage';
import type {
  CursorGrabState,
  InteractionMode,
  InteractionZone,
  LoadState,
  MovementMode,
} from '../types/hero';

export interface TiaHeroCanvasProps {
  interactionMode: InteractionMode;
  movementMode: MovementMode;
  greetSignal: number;
  resetSignal: number;
  onLoadStateChange: (state: LoadState) => void;
  onHoverChange: (hovering: boolean) => void;
  onFloorWalkClick: () => void;
  onCursorGrabFrame?: (state: CursorGrabState) => void;
}

// Pre-allocated math helpers outside render loop (zero GC)
const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();
const _rayMouse = new THREE.Vector2();
const _airPlane = new THREE.Plane();
const _airPlaneNormal = new THREE.Vector3();
const _airPlaneOrigin = new THREE.Vector3();
const _airHit = new THREE.Vector3();
const _handWorldL = new THREE.Vector3();
const _handWorldR = new THREE.Vector3();
const _handProj = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

export function TiaHeroCanvas({
  interactionMode,
  movementMode,
  greetSignal,
  resetSignal,
  onLoadStateChange,
  onHoverChange,
  onFloorWalkClick,
  onCursorGrabFrame,
}: TiaHeroCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const propsRef = useRef({
    interactionMode,
    movementMode,
    onLoadStateChange,
    onHoverChange,
    onFloorWalkClick,
    onCursorGrabFrame,
  });
  propsRef.current = {
    interactionMode,
    movementMode,
    onLoadStateChange,
    onHoverChange,
    onFloorWalkClick,
    onCursorGrabFrame,
  };

  const rigRef = useRef<TiaRigController | null>(null);
  const stageRef = useRef<StudioStage | null>(null);
  const charPosRef = useRef({ x: 0, z: 0 });
  const resetCameraFnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (greetSignal > 0) {
      rigRef.current?.triggerGreet(true);
    }
  }, [greetSignal]);

  useEffect(() => {
    if (resetSignal > 0) {
      rigRef.current?.resetPose();
      resetCameraFnRef.current?.();
      propsRef.current.onCursorGrabFrame?.({
        grabbed: false,
        screenX: 0,
        screenY: 0,
        strain: 0,
        pullX: 0,
        pullY: 0,
      });
    }
  }, [resetSignal]);

  useEffect(() => {
    const mountEl = containerRef.current;
    if (!mountEl) return;

    const isSoftwareGl = detectSoftwareGl();
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = reducedMotionQuery.matches;
    const onMotionPrefChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    reducedMotionQuery.addEventListener('change', onMotionPrefChange);

    const finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
    const isDesktopCursorEnv = () =>
      finePointerQuery.matches &&
      window.innerWidth >= 768 &&
      (mountEl.clientWidth || window.innerWidth) >= 768;
    let cursorSnatchAllowed = isDesktopCursorEnv();
    const onPointerMediaChange = () => {
      cursorSnatchAllowed = isDesktopCursorEnv();
    };
    finePointerQuery.addEventListener('change', onPointerMediaChange);

    // Transparent WebGL canvas so pure #FFFFFF page background stays 100% crisp white
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: true,
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5),
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.position = 'absolute';
    renderer.domElement.style.inset = '0';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.maxWidth = 'none';
    renderer.domElement.style.maxHeight = 'none';
    mountEl.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const width = mountEl.clientWidth || window.innerWidth;
    const height = mountEl.clientHeight || window.innerHeight;
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 40);
    camera.position.set(0, 1.06, 4.35);

    const stage = new StudioStage(scene, renderer, isSoftwareGl);
    stageRef.current = stage;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = 2.0;
    controls.maxDistance = 6.8;
    controls.minPolarAngle = Math.PI * 0.14;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.target.set(0, 0.72, 0);
    controls.enabled = propsRef.current.interactionMode === 'orbit';

    const characterPivot = new THREE.Group();
    scene.add(characterPivot);

    // Simplified collision proxy attached to characterPivot for stable, flicker-free raycasting
    const proxyGeo = new THREE.CylinderGeometry(0.58, 0.62, 1.56, 16);
    const proxyMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitProxy = new THREE.Mesh(proxyGeo, proxyMat);
    hitProxy.position.set(0, 0.78, 0);
    hitProxy.layers.set(1);
    characterPivot.add(hitProxy);

    // Precision bone-parented interactive zone colliders (ears, nose, crown, belly)
    const zoneSphereGeo = new THREE.SphereGeometry(1, 12, 10);
    const zoneProxies: THREE.Mesh[] = [];

    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);

    let pointerX = 0;
    let pointerY = 0;
    let cursorWorldX = 0;
    let cursorWorldY = 1.1;
    let cursorWorldZ = 0.35;
    let hasActiveCursor = false;
    let isMousePointer = false;
    let isHovering = false;
    let lastRaycastMs = 0;
    let lastPointerClientX = 0;
    let lastPointerClientY = 0;
    let lastPointerMoveMs = 0;
    let recentPointerSpeed = 0;
    let hasLastPointerClient = false;
    let hoveredZone: InteractionZone | null = null;
    let petStrokeAccum = 0;
    let lastPetTriggerMs = 0;

    // Cursor grab & forceful break-free state
    let catchProximityTimer = 0;
    let catchCooldown = 2.6; // Let initial Hi wave finish cleanly before grabbing
    let holdElapsed = 0;
    let breakFreeMeter = 0;
    let gentlePullTension = 0;
    let tugPullX = 0;
    let tugPullY = 0;
    let wasEmittingGrab = false;
    const forceSamples: Array<{ t: number; dist: number; dx: number; dy: number }> = [];
    const grabOut: CursorGrabState = {
      grabbed: false,
      screenX: 0,
      screenY: 0,
      strain: 0,
      pullX: 0,
      pullY: 0,
    };

    let pointerDownPos = { x: 0, y: 0 };
    let isUserOrbiting = false;
    let modelLoaded = false;
    let revealProgress = 0;

    controls.addEventListener('start', () => {
      isUserOrbiting = true;
    });
    controls.addEventListener('end', () => {
      isUserOrbiting = false;
    });

    const computeDesiredCamera = (
      aspect: number,
      charX: number,
      charZ: number,
      outPos: THREE.Vector3,
      outLook: THREE.Vector3,
    ) => {
      const isPortrait = aspect < 0.85;
      const followX = charX * (isPortrait ? 0.30 : 0.44);
      const followZ = charZ * 0.34;
      const dist = isPortrait
        ? THREE.MathUtils.clamp(2.55 / Math.max(aspect, 0.36), 5.15, 7.2)
        : 4.28;
      const camY = isPortrait ? 1.02 : 0.94;
      const lookY = isPortrait ? 0.78 : 0.72;
      outPos.set(followX, camY, followZ + dist);
      outLook.set(followX, lookY, followZ);
    };

    const currentLookAt = new THREE.Vector3(0, 0.72, 0);
    computeDesiredCamera(width / height, 0, 0, camera.position, currentLookAt);
    camera.lookAt(currentLookAt);
    controls.target.copy(currentLookAt);

    let forceCameraSnap = false;
    resetCameraFnRef.current = () => {
      pointerX = 0;
      pointerY = 0;
      hasActiveCursor = false;
      forceCameraSnap = true;
      isUserOrbiting = false;
    };

    // Load the Meshy bipedal rigged GLB (works on both root domains and subpath embeds)
    const loader = new GLTFLoader();
    loader.setCrossOrigin('anonymous');
    const modelUrl = new URL('models/tia-meshy.glb', document.baseURI).href;

    let disposed = false;
    let furHandle: FurSystemHandle | null = null;

    propsRef.current.onLoadStateChange({ status: 'loading', progress: 4 });

    loader.load(
      modelUrl,
      (gltf) => {
        if (disposed) return;

        const model = gltf.scene;

        // Upgrade base skin + attach 12 synchronized skinned volumetric fur shells & deeper blue grading
        furHandle = attachPlushFurSystem(model, renderer, isSoftwareGl);

        // Normalize scale so character stands cleanly at ~1.48m grounded flush on y = 0
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const targetHeight = 1.48;
        const scale = size.y > 0.001 ? targetHeight / size.y : 1;

        model.scale.setScalar(scale);
        model.position.set(
          -center.x * scale,
          -box.min.y * scale,
          -center.z * scale,
        );

        characterPivot.add(model);
        characterPivot.updateMatrixWorld(true);

        // Attach bone-parented tactile interaction spheres accurately mapped from bind-space coordinates
        let primarySkinnedMesh: THREE.SkinnedMesh | null = null;
        model.traverse((child) => {
          if (!primarySkinnedMesh && (child as THREE.SkinnedMesh).isSkinnedMesh) {
            primarySkinnedMesh = child as THREE.SkinnedMesh;
          }
        });
        const headBone = model.getObjectByName('mixamorigHead') ?? model;
        const spineBone =
          model.getObjectByName('mixamorigSpine1') ??
          model.getObjectByName('mixamorigSpine') ??
          model;

        const addZoneCollider = (
          zone: InteractionZone,
          bindCenter: [number, number, number],
          bindRadius: number,
          parentBone: THREE.Object3D,
        ) => {
          const refObj = primarySkinnedMesh ?? model;
          const worldCenter = new THREE.Vector3(
            bindCenter[0],
            bindCenter[1],
            bindCenter[2],
          );
          refObj.localToWorld(worldCenter);
          parentBone.worldToLocal(worldCenter);

          const refScale = new THREE.Vector3();
          const boneScale = new THREE.Vector3();
          refObj.getWorldScale(refScale);
          parentBone.getWorldScale(boneScale);
          const localRadius =
            bindRadius * (refScale.x / Math.max(0.0001, boneScale.x));

          const mesh = new THREE.Mesh(zoneSphereGeo, proxyMat);
          mesh.name = `tia_zone_${zone}`;
          mesh.userData.zone = zone;
          mesh.position.copy(worldCenter);
          mesh.scale.setScalar(localRadius);
          mesh.layers.set(1);
          parentBone.add(mesh);
          zoneProxies.push(mesh);
        };

        addZoneCollider('leftEar', [0.365, 0.805, -0.012], 0.145, headBone);
        addZoneCollider('rightEar', [-0.365, 0.805, -0.012], 0.145, headBone);
        addZoneCollider('nose', [0.0, 0.625, 0.23], 0.095, headBone);
        addZoneCollider('crown', [0.0, 0.905, 0.035], 0.155, headBone);
        addZoneCollider('belly', [0.0, 0.305, 0.135], 0.185, spineBone);

        rigRef.current = new TiaRigController(characterPivot, model, 0);

        if (!isSoftwareGl) {
          renderer.compile(scene, camera);
        }

        modelLoaded = true;
        revealProgress = 0;
        rigRef.current.triggerHiWave(true);
        propsRef.current.onLoadStateChange({ status: 'ready', progress: 100 });
      },
      (event) => {
        if (disposed) return;
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.min(98, Math.round((event.loaded / event.total) * 100));
          propsRef.current.onLoadStateChange({ status: 'loading', progress: pct });
        }
      },
      (err) => {
        if (disposed) return;
        console.error('Failed to load Meshy 3D model:', err);
        propsRef.current.onLoadStateChange({
          status: 'error',
          progress: 0,
          errorMessage: 'Unable to load 3D character file.',
        });
      },
    );

    /**
     * Projects the 2D pointer into full 3D space (both low near the floor AND high up in the air)
     * by intersecting a vertical camera-facing studio plane right in front of the koala.
     * Never fails when the cursor rises above the horizon, so he chases and reaches into the air too.
     */
    const projectCursorTo3D = (): boolean => {
      raycaster.setFromCamera(_rayMouse, camera);

      // Stable vertical plane at stage center (z = 0) so moving cursor up/down over him never shifts targetZ behind him!
      _airPlaneNormal.set(camera.position.x, 0, camera.position.z);
      if (_airPlaneNormal.lengthSq() < 0.0001) {
        _airPlaneNormal.set(0, 0, 1);
      } else {
        _airPlaneNormal.normalize();
      }

      _airPlaneOrigin.set(0, 0, 0);
      _airPlane.setFromNormalAndCoplanarPoint(_airPlaneNormal, _airPlaneOrigin);

      const hitAir = raycaster.ray.intersectPlane(_airPlane, _airHit);
      if (!hitAir) return false;

      // Keep chase target comfortably inside the visible hero stage and at steady stage depth
      const wx = THREE.MathUtils.clamp(_airHit.x, -1.55, 1.55);
      const wy = THREE.MathUtils.clamp(_airHit.y, 0.18, 2.45);
      const wz = THREE.MathUtils.clamp(_airHit.z, -0.22, 0.22);

      cursorWorldX = wx;
      cursorWorldY = wy;
      cursorWorldZ = wz;
      return true;
    };

    const updatePointerFromEvent = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      pointerX = THREE.MathUtils.clamp(nx, -1, 1);
      pointerY = THREE.MathUtils.clamp(ny, -1, 1);
      _rayMouse.set(pointerX, pointerY);
    };

    const triggerZoneInteraction = (zone: InteractionZone, fromRub: boolean) => {
      const rig = rigRef.current;
      if (!rig) return;
      switch (zone) {
        case 'leftEar':
          rig.triggerEarFlick('left', fromRub);
          break;
        case 'rightEar':
          rig.triggerEarFlick('right', fromRub);
          break;
        case 'nose':
          rig.triggerNoseBoop();
          break;
        case 'crown':
          rig.triggerHeadPat(fromRub ? 0.78 : 1.0);
          break;
        case 'belly':
          rig.triggerBellyTickle();
          break;
        default:
          if (!fromRub) {
            rig.triggerGreet(true);
          }
          break;
      }
    };

    const emitGrabReleased = () => {
      if (!wasEmittingGrab) return;
      wasEmittingGrab = false;
      grabOut.grabbed = false;
      grabOut.strain = 0;
      grabOut.pullX = 0;
      grabOut.pullY = 0;
      propsRef.current.onCursorGrabFrame?.(grabOut);
    };

    const onPointerMove = (e: PointerEvent) => {
      isMousePointer = e.pointerType === 'mouse';
      const now = performance.now();
      const dxPx = hasLastPointerClient ? e.clientX - lastPointerClientX : 0;
      const dyPx = hasLastPointerClient ? e.clientY - lastPointerClientY : 0;
      const stepDist = Math.hypot(dxPx, dyPx);
      const stepDt = hasLastPointerClient ? Math.max(0.004, (now - lastPointerMoveMs) / 1000) : 0.016;
      const instSpeed = stepDist / stepDt;
      recentPointerSpeed = recentPointerSpeed * 0.55 + instSpeed * 0.45;

      lastPointerClientX = e.clientX;
      lastPointerClientY = e.clientY;
      lastPointerMoveMs = now;
      hasLastPointerClient = true;

      updatePointerFromEvent(e.clientX, e.clientY);

      // While the koala is clutching the cursor, measure tug direction & require truly FORCEFUL movement to break free!
      const rig = rigRef.current;
      if (rig?.isHolding()) {
        if (stepDist > 0.5) {
          const ndx = dxPx / stepDist;
          const ndy = dyPx / stepDist;
          tugPullX = tugPullX * 0.45 + ndx * 0.55;
          tugPullY = tugPullY * 0.45 + ndy * 0.55;
          // Gentle mouse movement creates tactile elastic resistance without ever releasing the cursor
          gentlePullTension = Math.min(1, gentlePullTension + Math.min(stepDist / 110, 0.28));

          // Record into 180ms sliding window so single-event timestamp jitter can NEVER cause a false release!
          forceSamples.push({ t: now, dist: stepDist, dx: dxPx, dy: dyPx });
          const cutoff180 = now - 180;
          while (forceSamples.length > 0 && forceSamples[0].t < cutoff180) {
            forceSamples.shift();
          }

          if (holdElapsed > 0.35) {
            const cutoff120 = now - 120;
            let net120X = 0;
            let net120Y = 0;
            let path180 = 0;
            let reversals = 0;
            let prevDx = 0;
            let prevDy = 0;
            let hasPrevDir = false;

            for (let i = 0; i < forceSamples.length; i++) {
              const s = forceSamples[i];
              path180 += s.dist;
              if (s.t >= cutoff120) {
                net120X += s.dx;
                net120Y += s.dy;
              }
              if (s.dist > 6) {
                const ux = s.dx / s.dist;
                const uy = s.dy / s.dist;
                if (hasPrevDir && prevDx * ux + prevDy * uy < -0.35) {
                  reversals++;
                }
                prevDx = ux;
                prevDy = uy;
                hasPrevDir = true;
              }
            }

            const net120 = Math.hypot(net120X, net120Y);
            // 1. Forceful hard yank/whip (> 340px sustained net travel inside 120ms)
            if (net120 > 340) {
              breakFreeMeter = Math.min(1.15, breakFreeMeter + ((net120 - 340) / 260) * 0.34);
            }
            // 2. Vigorous rapid shake back-and-forth (> 460px path inside 180ms with direction reversal)
            if (path180 > 460 && reversals >= 1) {
              breakFreeMeter = Math.min(1.15, breakFreeMeter + ((path180 - 460) / 320) * 0.36);
            }
          }
        }
        return;
      }

      if (now - lastRaycastMs < 8 || !modelLoaded) return;
      lastRaycastMs = now;

      hasActiveCursor = projectCursorTo3D();

      raycaster.setFromCamera(_rayMouse, camera);
      const zoneHits = zoneProxies.length > 0 ? raycaster.intersectObjects(zoneProxies, false) : [];
      const bodyHits = zoneHits.length > 0 ? zoneHits : raycaster.intersectObject(hitProxy, false);
      const nextHover = bodyHits.length > 0;
      if (nextHover !== isHovering) {
        isHovering = nextHover;
        propsRef.current.onHoverChange(nextHover);
      }

      // Live tactile hover-petting & ear-brushing detection
      const activeZone =
        zoneHits.length > 0
          ? ((zoneHits[0].object.userData.zone as InteractionZone | undefined) ?? null)
          : null;

      if (activeZone) {
        if (activeZone !== hoveredZone) {
          hoveredZone = activeZone;
          petStrokeAccum = 0;
        }
        petStrokeAccum += Math.min(stepDist, 45);

        const threshold =
          activeZone === 'leftEar' || activeZone === 'rightEar'
            ? 18
            : activeZone === 'crown'
              ? 24
              : activeZone === 'nose'
                ? 28
                : 36;
        const cooldownMs =
          activeZone === 'leftEar' || activeZone === 'rightEar'
            ? 260
            : activeZone === 'crown'
              ? 300
              : activeZone === 'nose'
                ? 650
                : 520;

        if (petStrokeAccum >= threshold && now - lastPetTriggerMs >= cooldownMs) {
          petStrokeAccum = 0;
          lastPetTriggerMs = now;
          triggerZoneInteraction(activeZone, true);
        }
      } else {
        hoveredZone = null;
        petStrokeAccum = 0;
      }
    };

    const onPointerLeave = () => {
      hasLastPointerClient = false;
      recentPointerSpeed = 0;
      hoveredZone = null;
      petStrokeAccum = 0;
      catchProximityTimer = 0;
      // Do NOT drop the cursor if the koala is holding it — only forceful movement frees it!
      if (rigRef.current?.isHolding()) {
        return;
      }
      pointerX = 0;
      pointerY = 0;
      hasActiveCursor = false;
      if (isHovering) {
        isHovering = false;
        propsRef.current.onHoverChange(false);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      updatePointerFromEvent(e.clientX, e.clientY);
      if (modelLoaded) {
        hasActiveCursor = projectCursorTo3D();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!modelLoaded) return;
      if (rigRef.current?.isHolding()) return;
      const moveDist = Math.hypot(
        e.clientX - pointerDownPos.x,
        e.clientY - pointerDownPos.y,
      );
      if (moveDist > 8) return;

      updatePointerFromEvent(e.clientX, e.clientY);
      raycaster.setFromCamera(_rayMouse, camera);
      const zoneHits = zoneProxies.length > 0 ? raycaster.intersectObjects(zoneProxies, false) : [];
      if (zoneHits.length > 0) {
        const zone = (zoneHits[0].object.userData.zone as InteractionZone | undefined) ?? 'body';
        triggerZoneInteraction(zone, false);
        return;
      }
      const hits = raycaster.intersectObject(hitProxy, false);
      if (hits.length > 0) {
        rigRef.current?.triggerGreet(true);
      } else if (projectCursorTo3D()) {
        hasActiveCursor = true;
        rigRef.current?.setWalkTarget(cursorWorldX, cursorWorldZ);
        propsRef.current.onFloorWalkClick();
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
    };
    const onContextRestored = () => {
      renderer.render(scene, camera);
    };

    // Optional postMessage bridge so host websites can forward full-hero cursor tracking into the iframe
    const onWindowMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'tia-pointer' && typeof data.x === 'number' && typeof data.y === 'number') {
        pointerX = THREE.MathUtils.clamp(data.x, -1, 1);
        pointerY = THREE.MathUtils.clamp(data.y, -1, 1);
        _rayMouse.set(pointerX, pointerY);
        if (modelLoaded) {
          hasActiveCursor = data.active === false ? false : projectCursorTo3D();
        }
      } else if (data.type === 'tia-greet') {
        rigRef.current?.triggerGreet(true);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('message', onWindowMessage);
    document.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    let lastCanvasW = 0;
    let lastCanvasH = 0;
    let lastDpr = 0;
    let lastAspect = width / Math.max(1, height);

    const handleResize = () => {
      if (!mountEl) return;
      const rect = mountEl.getBoundingClientRect();
      const rawW = rect.width > 0 ? rect.width : mountEl.clientWidth || window.innerWidth;
      const rawH = rect.height > 0 ? rect.height : mountEl.clientHeight || window.innerHeight;
      const w = Math.max(1, Math.round(rawW));
      const h = Math.max(1, Math.round(rawH));
      const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

      if (w === lastCanvasW && h === lastCanvasH && dpr === lastDpr) return;

      const nextAspect = w / h;
      const aspectJumped = Math.abs(nextAspect - lastAspect) > 0.16;
      lastCanvasW = w;
      lastCanvasH = h;
      lastDpr = dpr;
      lastAspect = nextAspect;

      cursorSnatchAllowed = isDesktopCursorEnv();
      if (!cursorSnatchAllowed && rigRef.current?.isHolding()) {
        rigRef.current.releaseCursorGrab(false);
        holdElapsed = 0;
        breakFreeMeter = 0;
        forceSamples.length = 0;
        emitGrabReleased();
      }
      renderer.setPixelRatio(dpr);
      camera.aspect = nextAspect;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);

      if (aspectJumped && !isUserOrbiting) {
        computeDesiredCamera(
          nextAspect,
          charPosRef.current.x,
          charPosRef.current.z,
          camera.position,
          currentLookAt,
        );
        camera.lookAt(currentLookAt);
        controls.target.copy(currentLookAt);
      }
    };
    handleResize();
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(mountEl);
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);

    let frameId = 0;
    const clock = new THREE.Clock();
    let prevMode: InteractionMode = propsRef.current.interactionMode;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;

      // Self-heal viewport/DPR if mobile browser chrome or host iframe resized silently
      handleResize();

      const dt = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.getElapsedTime();
      const { interactionMode: mode, movementMode: moveMode } = propsRef.current;

      if (mode !== prevMode) {
        controls.enabled = mode === 'orbit';
        if (mode !== 'orbit') {
          isUserOrbiting = false;
        } else {
          forceCameraSnap = true;
        }
        prevMode = mode;
      }

      // Continuously keep 3D cursor projection fresh as camera follows character
      if (modelLoaded && hasActiveCursor) {
        projectCursorTo3D();
      }

      let excited = 0;
      let hoverBlend = 0;
      let charX = 0;
      let charZ = 0;
      let charLiftY = 0;

      if (modelLoaded && rigRef.current) {
        revealProgress = Math.min(1, revealProgress + dt * 2.4);
        const rigState = rigRef.current.update(
          dt,
          elapsed,
          pointerX,
          pointerY,
          cursorWorldX,
          cursorWorldY,
          cursorWorldZ,
          hasActiveCursor,
          isHovering,
          mode,
          moveMode,
          reducedMotion,
        );
        excited = rigState.excited;
        hoverBlend = rigState.hoverBlend;
        charX = rigState.worldX;
        charZ = rigState.worldZ;
        charLiftY = rigState.liftY;
        charPosRef.current.x = charX;
        charPosRef.current.z = charZ;

        furHandle?.update(elapsed, rigState.expression, rigState.ears, rigState.furPhysics);

        if (revealProgress < 1) {
          const ease = 1 - Math.pow(1 - revealProgress, 3);
          const entranceScale = 0.92 + ease * 0.08;
          characterPivot.scale.multiplyScalar(entranceScale);
        }

        // Project real 3D paw positions to screen pixels for cursor snatch & runaway grip!
        characterPivot.updateMatrixWorld(true);
        const rect = renderer.domElement.getBoundingClientRect();
        const rig = rigRef.current;

        const projectWorldToViewport = (
          worldPos: THREE.Vector3,
        ): { x: number; y: number } => {
          _handProj.copy(worldPos).project(camera);
          return {
            x: rect.left + (_handProj.x * 0.5 + 0.5) * rect.width,
            y: rect.top + (-_handProj.y * 0.5 + 0.5) * rect.height,
          };
        };

        recentPointerSpeed = THREE.MathUtils.damp(recentPointerSpeed, 0, 8.0, dt);

        if (rig.isHolding()) {
          // Release cleanly if user switched to orbit/seated mode or mobile viewport
          if (mode === 'orbit' || moveMode === 'seated' || !cursorSnatchAllowed) {
            rig.releaseCursorGrab(false);
            holdElapsed = 0;
            forceSamples.length = 0;
            emitGrabReleased();
          } else {
            holdElapsed += dt;
            // Fast decay ensures slow/casual movement can NEVER accumulate to break free
            breakFreeMeter = Math.max(0, breakFreeMeter - dt * 2.4);
            gentlePullTension = THREE.MathUtils.damp(gentlePullTension, 0, 7.5, dt);
            tugPullX = THREE.MathUtils.damp(tugPullX, 0, 6.5, dt);
            tugPullY = THREE.MathUtils.damp(tugPullY, 0, 6.5, dt);

            if (breakFreeMeter >= 1.0) {
              // Forceful yank succeeded — cursor pops free out of his hand!
              rig.releaseCursorGrab(true);
              catchCooldown = 2.8;
              holdElapsed = 0;
              breakFreeMeter = 0;
              gentlePullTension = 0;
              forceSamples.length = 0;
              emitGrabReleased();
            } else {
              const activeSide = rig.getHoldingHand();
              const handVec = activeSide === 'left' ? _handWorldL : _handWorldR;
              if (rig.getHandWorldPosition(activeSide, handVec)) {
                const screenPt = projectWorldToViewport(handVec);
                const strain = THREE.MathUtils.clamp(
                  breakFreeMeter * 0.85 + gentlePullTension * 0.22,
                  0,
                  1,
                );
                // Convert screen pull Y (+down) to 3D rig pull Y (+up)
                rig.setGrabTug(strain, tugPullX, -tugPullY);

                wasEmittingGrab = true;
                grabOut.grabbed = true;
                grabOut.screenX = screenPt.x;
                grabOut.screenY = screenPt.y;
                grabOut.strain = strain;
                grabOut.pullX = tugPullX;
                grabOut.pullY = tugPullY;
                propsRef.current.onCursorGrabFrame?.(grabOut);
              }
            }
          }
        } else {
          if (wasEmittingGrab) {
            emitGrabReleased();
          }
          holdElapsed = 0;
          catchCooldown = Math.max(0, catchCooldown - dt);

          const isPettingHeadZone =
            hoveredZone === 'leftEar' ||
            hoveredZone === 'rightEar' ||
            hoveredZone === 'crown' ||
            hoveredZone === 'nose';
          const canTryCatch =
            cursorSnatchAllowed &&
            moveMode === 'chase' &&
            mode !== 'orbit' &&
            hasActiveCursor &&
            isMousePointer &&
            hasLastPointerClient &&
            catchCooldown <= 0 &&
            !rig.isBusyForGrab() &&
            !isPettingHeadZone;

          if (canTryCatch) {
            let bestDist = Infinity;
            let bestHand: 'left' | 'right' = 'left';

            if (rig.getHandWorldPosition('left', _handWorldL)) {
              const pL = projectWorldToViewport(_handWorldL);
              const dL = Math.hypot(lastPointerClientX - pL.x, lastPointerClientY - pL.y);
              if (dL < bestDist) {
                bestDist = dL;
                bestHand = 'left';
              }
            }
            if (rig.getHandWorldPosition('right', _handWorldR)) {
              const pR = projectWorldToViewport(_handWorldR);
              const dR = Math.hypot(lastPointerClientX - pR.x, lastPointerClientY - pR.y);
              if (dR < bestDist) {
                bestDist = dR;
                bestHand = 'right';
              }
            }

            // Once his paw reaches the cursor (and user isn't speeding away), he snatches it and bolts!
            if (bestDist < 84 && recentPointerSpeed < 760) {
              catchProximityTimer += dt;
              if (catchProximityTimer >= 0.14) {
                catchProximityTimer = 0;
                holdElapsed = 0;
                breakFreeMeter = 0;
                gentlePullTension = 0;
                tugPullX = 0;
                tugPullY = 0;
                forceSamples.length = 0;
                rig.startCursorGrab(bestHand);
              }
            } else {
              catchProximityTimer = Math.max(0, catchProximityTimer - dt * 3.0);
            }
          } else {
            catchProximityTimer = Math.max(0, catchProximityTimer - dt * 3.0);
          }
        }
      }

      computeDesiredCamera(
        camera.aspect,
        charX,
        charZ,
        _camTargetPos,
        _camTargetLook,
      );

      if (mode === 'orbit') {
        if (forceCameraSnap && !isUserOrbiting) {
          const camBlend = 1 - Math.exp(-5.0 * dt);
          camera.position.lerp(_camTargetPos, camBlend);
          controls.target.lerp(_camTargetLook, camBlend);
          if (
            camera.position.distanceTo(_camTargetPos) < 0.02 &&
            controls.target.distanceTo(_camTargetLook) < 0.02
          ) {
            forceCameraSnap = false;
          }
        } else if (!isUserOrbiting) {
          controls.target.x = THREE.MathUtils.damp(controls.target.x, charX, 3.0, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, charZ, 3.0, dt);
        }
        controls.update();
      } else {
        forceCameraSnap = false;
        const parallaxFactor = reducedMotion ? 0.08 : 0.22;
        const targetPosX = _camTargetPos.x + pointerX * parallaxFactor;
        const targetPosY = _camTargetPos.y + pointerY * (parallaxFactor * 0.45);
        const targetPosZ = _camTargetPos.z;

        const camLambda = 5.2;
        camera.position.x = THREE.MathUtils.damp(camera.position.x, targetPosX, camLambda, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, targetPosY, camLambda, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, targetPosZ, camLambda, dt);

        currentLookAt.x = THREE.MathUtils.damp(currentLookAt.x, _camTargetLook.x, camLambda, dt);
        currentLookAt.y = THREE.MathUtils.damp(currentLookAt.y, _camTargetLook.y, camLambda, dt);
        currentLookAt.z = THREE.MathUtils.damp(currentLookAt.z, _camTargetLook.z, camLambda, dt);
        camera.lookAt(currentLookAt);
        controls.target.copy(currentLookAt);
      }

      stage.update(
        dt,
        renderer,
        pointerX,
        pointerY,
        charX,
        charZ,
        charLiftY,
        hoverBlend,
        excited,
      );

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      reducedMotionQuery.removeEventListener('change', onMotionPrefChange);
      finePointerQuery.removeEventListener('change', onPointerMediaChange);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('message', onWindowMessage);
      document.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
      controls.dispose();
      stage.dispose();
      proxyGeo.dispose();
      zoneSphereGeo.dispose();
      proxyMat.dispose();
      furHandle?.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mountEl) {
        mountEl.removeChild(renderer.domElement);
      }
      rigRef.current = null;
      stageRef.current = null;
      resetCameraFnRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 z-[1] h-full w-full overflow-hidden"
      aria-label="Interactive 3D TIA character canvas"
    />
  );
}
