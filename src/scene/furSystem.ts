import * as THREE from 'three';
import type { EarMotionState, FaceExpressionState, FurPhysicsState } from '../types/hero';

/**
 * Generates a seamless 256x256 ultra-soft plush fur DataTexture:
 * - R: soft Gaussian downy hair strand field (0..1) for smooth feathered velvet blending
 * - G: subtle silky tonal shimmer across fine hair wisps (0..1)
 * - B: micro-fluff variation (0..1)
 */
function createSoftFurTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);

  let seed = 13374209;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const heightField = new Float32Array(size * size);
  const toneField = new Float32Array(size * size);
  const curlField = new Float32Array(size * size);

  // Soft downy undercoat base
  for (let i = 0; i < size * size; i++) {
    heightField[i] = 0.08 + rand() * 0.06;
    toneField[i] = 0.5;
    curlField[i] = rand();
  }

  // Dense, silky, smoothly tapered teardrop plush fibers (crisp layered tips, zero moire/stripes!)
  const strandCount = 15500;
  for (let s = 0; s < strandCount; s++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const isSoftClump = s < 2600;
    const rx = isSoftClump ? 1.4 + rand() * 0.8 : 0.95 + rand() * 0.7;
    const ry = rx * (2.4 + rand() * 1.2);
    const peak = isSoftClump ? 0.56 + rand() * 0.42 : 0.50 + rand() * 0.50;
    const strandTone = 0.30 + rand() * 0.56;
    const strandCurl = rand();

    const minX = Math.floor(cx - rx - 1);
    const maxX = Math.ceil(cx + rx + 1);
    const minY = Math.floor(cy - ry - 1);
    const maxY = Math.ceil(cy + ry + 1);

    for (let y = minY; y <= maxY; y++) {
      const wy = ((y % size) + size) % size;
      const dy = (y - cy) / ry;
      const dy2 = dy * dy;
      if (dy2 >= 1.0) continue;

      // Gentle teardrop tip taper (0 at root/bottom, 1 at fine wispy tip)
      const t = (dy + 1.0) * 0.5;
      const taperWidth = Math.max(0.28, 1.0 - t * 0.45);
      const effRx = rx * taperWidth;

      for (let x = minX; x <= maxX; x++) {
        const wx = ((x % size) + size) % size;
        const dx = (x - cx) / effRx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1.0) continue;

        // Smooth bell-curve cross-section with a soft tapered crest toward the tip
        const cross = (1.0 - dx * dx);
        const lenFalloff = 1.0 - dy2;
        const bell = cross * cross * lenFalloff;
        const tipLift = 0.24 + 0.76 * bell * (1.08 - t * 0.20);
        const h = peak * tipLift;
        const idx = wy * size + wx;
        if (h > heightField[idx]) {
          heightField[idx] = h;
          toneField[idx] = strandTone;
          curlField[idx] = strandCurl;
        }
      }
    }
  }

  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    data[o] = Math.min(255, Math.max(0, Math.round(heightField[i] * 255)));
    data[o + 1] = Math.min(255, Math.max(0, Math.round(toneField[i] * 255)));
    data[o + 2] = Math.min(255, Math.max(0, Math.round(curlField[i] * 255)));
    data[o + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Balanced reference-matched linear-space color grading:
 * - Soft, rich sky-cornflower blue fur (neither dark indigo nor washed-out pastel)
 * - Clean warm snow-ivory plush belly, chest, muzzle & inner ears
 * - Smooth satin charcoal nose and crisp dark eyebrows/claws
 */
const REFERENCE_COLOR_GRADE_GLSL = /* glsl */ `
vec3 tiaGradeReferenceColor(vec3 linRgb, out float outFurColorMask, out float outBlueMask, out float outDarkFeature) {
  float maxC = max(linRgb.r, max(linRgb.g, linRgb.b));
  float minC = min(linRgb.r, min(linRgb.g, linRgb.b));
  float sat = (maxC - minC) / (maxC + 0.001);

  // Dark features: smooth satin charcoal nose, eyebrows & claws
  outDarkFeature = 1.0 - smoothstep(0.03, 0.145, maxC);

  // Sky-cornflower blue fur vs warm snow-ivory belly/muzzle/inner-ears
  float blueExcess = linRgb.b - max(linRgb.r, linRgb.g * 0.90);
  outBlueMask = smoothstep(0.012, 0.085, blueExcess) * smoothstep(0.03, 0.11, maxC);
  float creamMask = (1.0 - outBlueMask) * smoothstep(0.16, 0.38, maxC) * (1.0 - smoothstep(0.26, 0.52, sat));

  outFurColorMask = clamp(outBlueMask + creamMask * 0.94, 0.0, 1.0) * (1.0 - outDarkFeature);

  // Rich sky-cornflower blue ramp with deeper shadow crevices matching reference koala
  float luma = dot(linRgb, vec3(0.2126, 0.7152, 0.0722));
  float blueTone = clamp(pow(max(luma, 0.001), 0.88) * 1.22, 0.0, 1.0);
  vec3 refDeepBlue = vec3(0.018, 0.062, 0.215);
  vec3 refMidBlue  = vec3(0.056, 0.165, 0.445);
  vec3 refLitBlue  = vec3(0.128, 0.285, 0.595);
  vec3 refBlue = mix(refDeepBlue, refMidBlue, smoothstep(0.0, 0.54, blueTone));
  refBlue = mix(refBlue, refLitBlue, smoothstep(0.46, 1.0, blueTone));

  vec3 softOrig = pow(max(linRgb, vec3(0.0001)), vec3(1.18)) * vec3(0.80, 0.88, 0.97);
  vec3 gradedBlue = mix(softOrig, refBlue, 0.62);
  float gbLuma = dot(gradedBlue, vec3(0.2126, 0.7152, 0.0722));
  gradedBlue = mix(vec3(gbLuma), gradedBlue, 1.05);

  // Soft warm off-white belly & muzzle with gentle tuft depth instead of flat bright white
  vec3 gradedCream = pow(max(linRgb, vec3(0.0001)), vec3(1.08)) * vec3(0.88, 0.86, 0.84);

  // Soft matte-satin charcoal nose & claws
  vec3 gradedDark = pow(max(linRgb, vec3(0.0001)), vec3(1.36)) * 0.56;

  vec3 res = mix(linRgb, gradedBlue, outBlueMask);
  res = mix(res, gradedCream, creamMask);
  res = mix(res, gradedDark, outDarkFeature);
  return clamp(res, 0.0, 1.0);
}
`;

/**
 * Shared bind-space anatomical mask:
 * - Returns silky-smooth 0% fur over eyes, eyelids, nose, and smile mouth
 * - Keeps body fur downy & cushion-soft with neat feathery ear & crown halos
 */
const ANATOMICAL_FUR_MASK_GLSL = /* glsl */ `
float tiaComputeSmoothFaceMask(vec3 bindPos) {
  float ax = abs(bindPos.x);

  // Exact measured eye + eyelid socket zone (centered at |x|=0.133, y=0.676)
  vec3 eyeDelta = vec3((ax - 0.133) / 0.070, (bindPos.y - 0.676) / 0.066, (bindPos.z - 0.195) / 0.13);
  float eyeMask = 1.0 - smoothstep(0.68, 1.15, length(eyeDelta));

  // Exact measured plump koala nose zone (centered at x=0, y=0.625)
  vec3 noseDelta = vec3(ax / 0.066, (bindPos.y - 0.625) / 0.074, (bindPos.z - 0.220) / 0.13);
  float noseMask = 1.0 - smoothstep(0.68, 1.15, length(noseDelta));

  // Exact measured smile / muzzle lip zone (centered at x=0, y=0.535)
  vec3 mouthDelta = vec3(ax / 0.112, (bindPos.y - 0.535) / 0.052, (bindPos.z - 0.205) / 0.13);
  float mouthMask = 1.0 - smoothstep(0.65, 1.12, length(mouthDelta));

  return clamp(max(eyeMask, max(noseMask, mouthMask)), 0.0, 1.0);
}

float tiaComputeFurLengthScale(vec3 bindPos) {
  float ax = abs(bindPos.x);

  // Soft feathery ear fluff halo (clean & rounded, never bloated)
  float earBoost = smoothstep(0.19, 0.30, ax) * smoothstep(0.54, 0.68, bindPos.y);

  // Soft fluffy crown tuft
  float crownBoost = smoothstep(0.83, 0.94, bindPos.y) * (1.0 - smoothstep(0.06, 0.20, ax));

  // Soft plush chest fluff
  float chestBoost =
    smoothstep(0.04, 0.14, bindPos.z) *
    smoothstep(0.20, 0.32, bindPos.y) *
    (1.0 - smoothstep(0.38, 0.48, bindPos.y)) *
    (1.0 - smoothstep(0.08, 0.17, ax));

  // Keep fingertips & claws smooth
  float clawClear =
    smoothstep(0.31, 0.38, ax) *
    (1.0 - smoothstep(0.46, 0.54, bindPos.y)) *
    smoothstep(0.30, 0.38, bindPos.y);

  // Keep forehead brow fur softly plush & neat (never shaved bald!)
  vec3 browNeatDelta = vec3((ax - 0.130) / 0.072, (bindPos.y - 0.794) / 0.046, (bindPos.z - 0.155) / 0.12);
  float browNeat = (1.0 - smoothstep(0.55, 1.10, length(browNeatDelta))) * 0.34;

  float faceProtect = clamp(tiaComputeSmoothFaceMask(bindPos) + clawClear * 0.72, 0.0, 1.0);
  float baseLen = (0.88 + earBoost * 0.54 + crownBoost * 0.38 + chestBoost * 0.22) * (1.0 - browNeat);
  return baseLen * (1.0 - faceProtect);
}
`;

/**
 * Real-time animated analytical bind-space SDF facial expressions:
 * - Expressive animated curved eyebrows (lift, arch, curious asymmetric tilt)
 * - Glossy round eyes with real-time cursor gaze tracking, natural blinking & happy smile-squint
 * - Plump baby-smooth rounded koala nose with soft symmetrical nostrils
 * - Live animated smile (widens, lifts corners, opens joyfully with rosy tongue or closes gently)
 */
/**
 * Shared bind-space soft-tissue 3D ear deformation (applied identically to the base SkinnedMesh
 * AND all 7 volumetric fur shells right before skinning so fur + ear move as ONE plush volume):
 * - uEarLeft / uEarRight = vec3(flapUpDown, swivelForwardBack, pitchTilt) in radians
 * - Smooth progressive cartilage bend from skull attachment (|x|=0.228) to fluffy outer rim (|x|=0.483)
 */
const EAR_DEFORM_VERTEX_GLSL = /* glsl */ `
uniform vec3 uEarLeft;
uniform vec3 uEarRight;

void tiaGetEarAngles(vec3 bindPos, out vec3 pivot, out vec3 angles, out float flex) {
  float ax = abs(bindPos.x);
  float side = bindPos.x >= 0.0 ? 1.0 : -1.0;
  float maskX = smoothstep(0.228, 0.355, ax);
  float maskY = smoothstep(0.565, 0.655, bindPos.y);
  float w = maskX * maskY;
  float tipExtra = smoothstep(0.32, 0.48, ax);
  flex = w * (0.72 + 0.52 * tipExtra);
  pivot = vec3(side * 0.245, 0.795, -0.010);
  vec3 ctrl = side > 0.0 ? uEarLeft : uEarRight;
  // angles = (aX pitch, aY swivel, aZ flap)
  angles = vec3(ctrl.z * flex, -side * ctrl.y * flex, side * ctrl.x * flex);
}

vec3 tiaRotateEarVec(vec3 v, vec3 a) {
  // 1. Z-axis flap (perk up / droop down)
  float cz = cos(a.z);
  float sz = sin(a.z);
  vec3 r = vec3(v.x * cz - v.y * sz, v.x * sz + v.y * cz, v.z);
  // 2. Y-axis swivel (perk forward toward sound/cursor / sweep back softly)
  float cy = cos(a.y);
  float sy = sin(a.y);
  r = vec3(r.x * cy + r.z * sy, r.y, -r.x * sy + r.z * cy);
  // 3. X-axis soft-tissue tilt (head-nod & hop lag)
  float cx = cos(a.x);
  float sx = sin(a.x);
  r = vec3(r.x, r.y * cx - r.z * sx, r.y * sx + r.z * cx);
  return r;
}

vec3 tiaDeformEarPos(vec3 pos, vec3 bindPos) {
  vec3 pivot;
  vec3 angles;
  float flex;
  tiaGetEarAngles(bindPos, pivot, angles, flex);
  if (flex <= 0.0001) return pos;
  return pivot + tiaRotateEarVec(pos - pivot, angles);
}

vec3 tiaDeformEarNormal(vec3 nrm, vec3 bindPos) {
  vec3 pivot;
  vec3 angles;
  float flex;
  tiaGetEarAngles(bindPos, pivot, angles, flex);
  if (flex <= 0.0001) return nrm;
  return normalize(tiaRotateEarVec(nrm, angles));
}
`;

/**
 * Shared animated plush jet-black eyebrow SDF + static-brow forehead cleanup
 * Used identically on BOTH basePhysicalMat AND all 7 volumetric fur shells so the eyebrows
 * grow as real velvety black fur right inside his royal-blue forehead fur (zero bald patch, zero white blotch!).
 */
const BROW_SDF_GLSL = /* glsl */ `
uniform float uBrowRaise;
uniform float uBrowTilt;

float tiaEvalEyeRimOval(vec3 bindPos) {
  float ax = abs(bindPos.x);
  float ex = ax - 0.133;
  float ey = bindPos.y - 0.676;
  float erx = ex * 0.9982 + ey * 0.0600;
  float ery = -ex * 0.0600 + ey * 0.9982;
  return length(vec2(erx / 0.0585, ery / 0.0550));
}

// Exact slanted capsule covering 100% of the baked static GLB eyebrow (diffuse + normal-map ridge + fringe)
float tiaStaticBrowEraseZone(vec3 bindPos) {
  float ax = abs(bindPos.x);
  float y = bindPos.y;
  float zMask = smoothstep(0.072, 0.105, bindPos.z);
  float rimOval = tiaEvalEyeRimOval(bindPos);
  // Slopes cleanly along the exact measured baked brow path: (0.112, 0.804) -> (0.198, 0.768)
  float t = clamp((ax - 0.112) / 0.086, 0.0, 1.0);
  float cx = 0.112 + t * 0.086;
  float cy = mix(0.804, 0.768, t) + 0.008 * sin(t * 3.14159);
  vec2 d = vec2((ax - cx) / 0.032, (y - cy) / 0.028);
  float capsule = 1.0 - smoothstep(0.68, 1.25, length(d));
  return capsule * smoothstep(1.06, 1.18, rimOval) * zMask;
}

// Replaces the raw ungraded baked eyebrow pixels with the exact measured surrounding forehead blue
// BEFORE tiaGradeReferenceColor runs, so base skin and all 7 fur shells match seamlessly with zero seams!
vec3 tiaCleanRawStaticBrow(vec3 bindPos, vec3 rawLinCol, out float outZone) {
  outZone = tiaStaticBrowEraseZone(bindPos);
  if (outZone <= 0.001) return rawLinCol;
  // Exact linear equivalent of measured surrounding forehead texture sRGB(104, 156, 218)
  vec3 rawForeheadBlue = vec3(0.138, 0.332, 0.703);
  return mix(rawLinCol, rawForeheadBlue, outZone);
}

// Smooth round-capped plush koala eyebrow SDF (0..1)
float tiaEvalAnimatedBrow(vec3 bindPos) {
  float zMask = smoothstep(0.075, 0.115, bindPos.z);
  if (zMask <= 0.001) return 0.0;

  float x = bindPos.x;
  float y = bindPos.y;
  float ax = abs(x);
  float sideSign = x >= 0.0 ? 1.0 : -1.0;

  float halfW = 0.044;
  float centerX = 0.130;
  float bu = (ax - centerX) / halfW;
  float buClamped = clamp(bu, -1.0, 1.0);

  float sideLift = uBrowRaise * 0.017 + uBrowTilt * sideSign * 0.010;
  float archAmt = 0.015 + max(0.0, uBrowRaise) * 0.007;
  float closestX = centerX + buClamped * halfW;
  float closestY =
    0.785 +
    sideLift +
    archAmt * (1.0 - buClamped * buClamped) -
    0.011 * buClamped -
    0.004 * (uBrowTilt * sideSign) * buClamped;

  // Plump rounded inner end tapering gently to a soft rounded outer tip
  float radius = mix(0.0108, 0.0068, smoothstep(-0.35, 1.0, buClamped));
  float d = length(vec2(ax - closestX, y - closestY));
  return (1.0 - smoothstep(radius * 0.56, radius + 0.0036, d)) * zMask;
}
`;

const SMOOTH_FACE_SDF_GLSL = /* glsl */ `
uniform float uBlink;
uniform float uHappySquint;
uniform vec2 uEyeLook;
uniform float uSmile;
uniform float uMouthOpen;
uniform float uBlush;

vec3 tiaRefineSmoothFace(
  vec3 bindPos,
  vec3 linCol,
  out float outEyeGlass,
  out float outNoseSatin,
  out float outSmileSmooth,
  out float outCatchlight,
  out float outBrowMask
) {
  outEyeGlass = 0.0;
  outNoseSatin = 0.0;
  outSmileSmooth = 0.0;
  outCatchlight = 0.0;
  outBrowMask = 0.0;

  float frontMask = smoothstep(0.095, 0.155, bindPos.z);
  float browFrontMask = smoothstep(0.070, 0.110, bindPos.z);
  if (browFrontMask <= 0.001) return linCol;

  float x = bindPos.x;
  float y = bindPos.y;
  float ax = abs(x);
  vec3 col = linCol;

  // Linear-space graded plush tones synced to richer sky-cornflower blue & soft ivory
  vec3 creamLin = vec3(0.70, 0.68, 0.66);
  vec3 blueBridgeLin = vec3(0.056, 0.165, 0.445);

  // Precompute eye oval coordinates
  float ex = ax - 0.133;
  float ey = y - 0.676;
  float ca = 0.9982; // cos(0.06)
  float sa = 0.0600; // sin(0.06)
  float erx = ex * ca + ey * sa;
  float ery = -ex * sa + ey * ca;
  float rimOval = length(vec2(erx / 0.0585, ery / 0.0550));

  // === 0. PAINT SOFT DARK-CHARCOAL ANIMATED BROW ===
  float browMask = tiaEvalAnimatedBrow(bindPos);
  if (browMask > 0.001) {
    vec3 browCol = vec3(0.018, 0.020, 0.024);
    col = mix(col, browCol, browMask);
    outBrowMask = browMask;
  }

  // === 1. ANIMATED ROUND GLOSSY EYES (Gaze Tracking + Natural Blinking + Happy Squint!) ===
  float eyeCleanD = length(vec2(erx / 0.072, ery / 0.068));
  float eyeClean = (1.0 - smoothstep(0.84, 1.05, eyeCleanD)) * frontMask;

  float lashThick = mix(0.036, 0.108, smoothstep(-0.020, 0.036, ery));
  float scleraOval = length(vec2(
    erx / (0.0585 * (1.0 - lashThick)),
    (ery + 0.0022) / (0.0550 * (1.0 - lashThick))
  ));

  if (eyeClean > 0.001) {
    // Erase any jagged dark polygon corners outside our smooth round eyelid rim
    float maxC = max(col.r, max(col.g, col.b));
    float isDarkOld = 1.0 - smoothstep(0.04, 0.24, maxC);
    float eraseOld = eyeClean * smoothstep(0.93, 1.03, rimOval) * isDarkOld;
    col = mix(col, creamLin * 0.86, eraseOld);

    float outerEyeMask = (1.0 - smoothstep(0.968, 1.015, rimOval)) * frontMask;
    float innerScleraMask = (1.0 - smoothstep(0.962, 1.010, scleraOval)) * outerEyeMask;

    // Animated upper & lower eyelids (blink closes smoothly; happySquint curves lower cheek gently upward!)
    float upperLidY = mix(0.058, -0.014, uBlink) - (erx * erx) * mix(1.2, 2.6, uBlink);
    float happyArc = uHappySquint * (0.024 - (erx * erx) * 6.2);
    float lowerLidY = mix(-0.058, -0.015, uBlink) + max(0.0, happyArc);

    float belowUpperLid = 1.0 - smoothstep(-0.0022, 0.0022, ery - upperLidY);
    float aboveLowerLid = smoothstep(-0.0022, 0.0022, ery - lowerLidY);
    float openAperture = innerScleraMask * belowUpperLid * aboveLowerLid;

    // Base dark lash rim around eye oval
    col = mix(col, vec3(0.004, 0.005, 0.009), outerEyeMask);

    // Closed eyelid plush blue fur fill (visible during blinks & happy eye-squints!)
    float closedUpper = outerEyeMask * smoothstep(-0.002, 0.0025, ery - upperLidY);
    float closedLower = outerEyeMask * (1.0 - smoothstep(-0.0025, 0.002, ery - lowerLidY));
    vec3 upperLidCol = mix(vec3(0.104, 0.246, 0.548), vec3(0.054, 0.158, 0.425), smoothstep(0.045, -0.020, ery));
    vec3 lowerLidCol = mix(vec3(0.072, 0.188, 0.468), vec3(0.108, 0.250, 0.550), smoothstep(-0.048, -0.005, ery));
    col = mix(col, upperLidCol, closedUpper * smoothstep(0.02, 0.14, uBlink));
    col = mix(col, lowerLidCol, closedLower * smoothstep(0.02, 0.14, max(uBlink, uHappySquint)));

    // Glossy pearl-white sclera with gentle soft upper-eyelid shadow
    float scleraShade = mix(0.68, 1.0, smoothstep(upperLidY, upperLidY - 0.055, ery));
    col = mix(col, vec3(0.88, 0.90, 0.94) * scleraShade, openAperture);

    // Perfectly circular cerulean-cobalt iris & velvety black pupil tracking uEyeLook!
    float eyeCenterX = x >= 0.0 ? 0.125 : -0.125;
    vec2 irisRel = vec2(
      x - (eyeCenterX + uEyeLook.x * 0.0135),
      y - (0.672 + uEyeLook.y * 0.0115)
    );
    float irisDist = length(irisRel);
    float irisMask = (1.0 - smoothstep(0.0425, 0.0452, irisDist)) * openAperture;
    float pupilMask = (1.0 - smoothstep(0.0320, 0.0345, irisDist)) * openAperture;

    float irisGlow = smoothstep(0.0285, 0.0415, irisDist) * smoothstep(0.018, -0.036, irisRel.y);
    vec3 irisCol = mix(vec3(0.003, 0.018, 0.085), vec3(0.048, 0.285, 0.79), irisGlow);
    col = mix(col, irisCol, irisMask);
    col = mix(col, vec3(0.0018, 0.0022, 0.0045), pupilMask);

    // Crisp round glossy specular catchlights gliding subtly with gaze
    vec2 spRel = vec2(
      x - (eyeCenterX + uEyeLook.x * 0.0055),
      y - (0.672 + uEyeLook.y * 0.0050)
    );
    float catchMain = 1.0 - smoothstep(0.0084, 0.0110, length(spRel - vec2(0.0138, 0.0158)));
    float catchSub  = 1.0 - smoothstep(0.0038, 0.0056, length(spRel - vec2(-0.0150, -0.0142)));
    float catchAmt = clamp(catchMain + catchSub * 0.55, 0.0, 1.0) * openAperture;
    col = mix(col, vec3(1.0), catchAmt);

    // Crisp curved dark lash line gliding along the closing upper eyelid & happy squint crescent!
    float upperLashLine =
      (1.0 - smoothstep(0.0014, 0.0042, abs(ery - upperLidY))) *
      outerEyeMask *
      smoothstep(0.03, 0.16, uBlink);
    float lowerSquintLine =
      (1.0 - smoothstep(0.0012, 0.0034, abs(ery - lowerLidY))) *
      outerEyeMask *
      smoothstep(0.08, 0.28, uHappySquint) *
      (1.0 - smoothstep(0.65, 0.92, uBlink));
    col = mix(col, vec3(0.004, 0.005, 0.009), clamp(upperLashLine + lowerSquintLine * 0.72, 0.0, 1.0));

    outEyeGlass = openAperture;
    outCatchlight = catchAmt;
  }

  // === 2. PLUMP, BABY-SMOOTH ROUND KOALA NOSE (x=0, y=0.625) ===
  float ny = y - 0.625;
  float noseW = mix(0.0545, 0.0485, smoothstep(-0.045, 0.055, ny));
  float nux = abs(ax / noseW);
  float nuy = abs(ny / 0.0625);
  float noseSdf = pow(pow(max(nux, 0.0001), 2.35) + pow(max(nuy, 0.0001), 2.35), 1.0 / 2.35);
  float noseCleanZone = (1.0 - smoothstep(0.94, 1.24, noseSdf)) * frontMask;

  if (noseCleanZone > 0.001) {
    float maxC = max(col.r, max(col.g, col.b));
    float isDarkOldNose = 1.0 - smoothstep(0.05, 0.28, maxC);
    float bgIsCream = smoothstep(0.642, 0.592, y);
    vec3 patchCol = mix(blueBridgeLin, creamLin, bgIsCream);
    float eraseFringe = noseCleanZone * smoothstep(0.96, 1.05, noseSdf) * isDarkOldNose;
    col = mix(col, patchCol, eraseFringe);

    float noseMask = (1.0 - smoothstep(0.968, 1.015, noseSdf)) * frontMask;
    float domeHL = exp(-((ax / 0.030) * (ax / 0.030) + ((ny - 0.022) / 0.025) * ((ny - 0.022) / 0.025)));
    float domeEdge = smoothstep(0.30, 1.0, noseSdf);
    vec3 noseCol = mix(vec3(0.015, 0.017, 0.022), vec3(0.005, 0.006, 0.009), domeEdge);
    noseCol += vec3(0.018, 0.020, 0.026) * domeHL;

    vec2 nostRel = vec2((ax - 0.021) / 0.011, (ny + 0.036 - (ax - 0.021) * 0.25) / 0.0075);
    float nostril = 1.0 - smoothstep(0.50, 1.05, length(nostRel));
    noseCol = mix(noseCol, vec3(0.0018, 0.0020, 0.0030), nostril * 0.80);

    col = mix(col, noseCol, noseMask);
    outNoseSatin = noseMask;
  }

  // === 3. LIVE ANIMATED SMILE & MOUTH (uSmile widens & lifts corners; uMouthOpen opens joyfully!) ===
  float smileZone =
    (1.0 - smoothstep(0.095, 0.132, ax)) *
    smoothstep(0.486, 0.506, y) *
    (1.0 - smoothstep(0.574, 0.592, y)) *
    frontMask;

  if (smileZone > 0.001) {
    float keepBelowNose = smoothstep(0.985, 1.05, noseSdf);

    // Smoothly blend out jagged old static mouth pixels back to soft ivory muzzle cream
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float isOldMouth = (1.0 - smoothstep(0.32, 0.64, luma)) * smoothstep(0.574, 0.550, y + ax * 0.08);
    float eraseMouth = smileZone * isOldMouth * keepBelowNose;
    col = mix(col, creamLin * 0.96, eraseMouth);

    float smileWidth = mix(0.078, 0.100, uSmile);
    float cornerLift = mix(0.018, 0.031, uSmile);
    float upperCenterY = mix(0.533, 0.541, uSmile);
    float openGap = mix(0.001, 0.038, uMouthOpen);

    float xn = clamp(ax / smileWidth, 0.0, 1.35);
    float upperLipY = upperCenterY + cornerLift * (xn * xn);
    float lowerLipY = (upperCenterY - openGap) + (cornerLift + openGap) * pow(max(xn, 0.0001), 1.74);

    float insideX = 1.0 - smoothstep(0.91, 1.02, xn);
    float belowUpper = 1.0 - smoothstep(-0.0018, 0.0022, y - upperLipY);
    float aboveLower = smoothstep(-0.0022, 0.0018, y - lowerLipY);
    float openMouth = insideX * belowUpper * aboveLower * smoothstep(0.05, 0.16, uMouthOpen) * keepBelowNose * frontMask;

    // Graceful tapered smile arc line (stays clean & cute even when mouth is softly closed!)
    float upperLine =
      (1.0 - smoothstep(0.0016, 0.0044, abs(y - upperLipY))) *
      (1.0 - smoothstep(0.93, 1.05, xn)) *
      keepBelowNose *
      frontMask;

    // Soft warm lower-lip cushion shade right beneath the smile
    float lowerShade =
      (1.0 - smoothstep(0.001, 0.0065, abs(y - lowerLipY))) *
      insideX *
      (1.0 - openMouth) *
      frontMask *
      (0.18 + 0.14 * uMouthOpen);

    float tongueY = (upperCenterY - openGap * 0.45) - 0.010 * (xn * xn);
    float tongueMask = (1.0 - smoothstep(-0.004, 0.006, y - tongueY)) * openMouth;
    float mouthDepth = smoothstep(upperCenterY - openGap, upperCenterY + 0.004, y);
    vec3 mouthCol = mix(vec3(0.33, 0.078, 0.090), vec3(0.10, 0.022, 0.028), mouthDepth);
    mouthCol = mix(mouthCol, vec3(0.54, 0.165, 0.180), tongueMask * 0.85);

    col = mix(col, mouthCol, openMouth);
    col = mix(col, vec3(0.062, 0.020, 0.026), upperLine * 0.88);
    col = mix(col, creamLin * 0.78, lowerShade);

    outSmileSmooth = clamp(openMouth + upperLine, 0.0, 1.0);
  }

  // === 4. SOFT WARM ROSY CHEEK BLUSH (glows softly when petted, booped, tickled, or super happy!) ===
  if (uBlush > 0.005) {
    vec2 blushRel = vec2((ax - 0.148) / 0.056, (y - 0.592) / 0.034);
    float blushDist2 = dot(blushRel, blushRel);
    float blushGlow = exp(-blushDist2 * 1.45) * frontMask * uBlush * 0.30;
    col = mix(col, vec3(0.92, 0.34, 0.42), clamp(blushGlow, 0.0, 0.34));
  }

  return clamp(col, 0.0, 1.0);
}
`;

export interface FurSystemHandle {
  update: (
    elapsed: number,
    expression?: FaceExpressionState,
    ears?: EarMotionState,
    furPhysics?: FurPhysicsState,
  ) => void;
  dispose: () => void;
}

const FUR_SHELL_COUNT = 12;
const BASE_FUR_LENGTH = 0.022;

/**
 * Upgrades the loaded Meshy koala SkinnedMesh with:
 * 1. Real-time animated facial expressions (brows, blinking, gaze-tracking glossy eyes, smooth nose & smile)
 * 2. 12 cohesive feathered skinned fur shells with real-time GPU fur physics (inertia, whip, puff, wind, ripples)
 */
export function attachPlushFurSystem(
  model: THREE.Object3D,
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
): FurSystemHandle {
  const disposables: Array<{ dispose: () => void }> = [];
  const timeUniforms: Array<{ value: number }> = [];

  // Shared live expression & ear-physics uniforms updated every frame with zero GC allocations
  const exprUniforms = {
    uBlink: { value: 0 },
    uHappySquint: { value: 0 },
    uEyeLook: { value: new THREE.Vector2(0, 0) },
    uBrowRaise: { value: 0.08 },
    uBrowTilt: { value: 0 },
    uSmile: { value: 0.55 },
    uMouthOpen: { value: 0.45 },
    uBlush: { value: 0 },
    uEarLeft: { value: new THREE.Vector3(0, 0, 0) },
    uEarRight: { value: new THREE.Vector3(0, 0, 0) },
  };

  // Shared live GPU fur-physics uniforms updated every frame with zero GC allocations
  const furPhysicsUniforms = {
    uFurSway: { value: new THREE.Vector3(0, 0, 0) },
    uFurAngular: { value: new THREE.Vector2(0, 0) },
    uFurPuff: { value: 0 },
    uFurWind: { value: 0 },
    uFurRipple: { value: new THREE.Vector2(0, 0) },
    uFurRippleOrigin: { value: new THREE.Vector2(0, 0.65) },
  };

  const maxAnisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const strandTex = createSoftFurTexture(256);
  strandTex.anisotropy = maxAnisotropy;
  disposables.push(strandTex);

  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  model.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
      skinnedMeshes.push(child as THREE.SkinnedMesh);
    }
  });

  for (const baseMesh of skinnedMeshes) {
    baseMesh.castShadow = !isSoftwareGl;
    baseMesh.receiveShadow = !isSoftwareGl;
    baseMesh.frustumCulled = false;

    const origMat = (
      Array.isArray(baseMesh.material) ? baseMesh.material[0] : baseMesh.material
    ) as THREE.MeshStandardMaterial;
    if (!origMat) continue;

    if (origMat.map) {
      origMat.map.anisotropy = maxAnisotropy;
      origMat.map.colorSpace = THREE.SRGBColorSpace;
    }
    if (origMat.normalMap) {
      origMat.normalMap.anisotropy = maxAnisotropy;
    }
    if (origMat.roughnessMap) {
      origMat.roughnessMap.anisotropy = maxAnisotropy;
    }

    // 1. Base Mesh: balanced soft sky-cornflower velvet body + warm snow-ivory belly + analytical smooth face
    const basePhysicalMat = new THREE.MeshPhysicalMaterial({
      map: origMat.map,
      normalMap: origMat.normalMap,
      // Keep normal map super gentle on the body so he feels soft & smooth, never bumpy/crunchy
      normalScale: new THREE.Vector2(0.30, 0.30),
      roughnessMap: origMat.roughnessMap,
      metalnessMap: origMat.metalnessMap,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.35,
      sheen: 0.58,
      sheenRoughness: 0.72,
      sheenColor: new THREE.Color(0x6fa2e2),
      clearcoat: 0.0,
      side: THREE.FrontSide,
    });

    basePhysicalMat.onBeforeCompile = (shader) => {
      shader.uniforms.uBlink = exprUniforms.uBlink;
      shader.uniforms.uHappySquint = exprUniforms.uHappySquint;
      shader.uniforms.uEyeLook = exprUniforms.uEyeLook;
      shader.uniforms.uBrowRaise = exprUniforms.uBrowRaise;
      shader.uniforms.uBrowTilt = exprUniforms.uBrowTilt;
      shader.uniforms.uSmile = exprUniforms.uSmile;
      shader.uniforms.uMouthOpen = exprUniforms.uMouthOpen;
      shader.uniforms.uBlush = exprUniforms.uBlush;
      shader.uniforms.uEarLeft = exprUniforms.uEarLeft;
      shader.uniforms.uEarRight = exprUniforms.uEarRight;

      shader.vertexShader =
        `varying vec3 vBaseBindPos;\n${EAR_DEFORM_VERTEX_GLSL}\n` +
        shader.vertexShader
          .replace(
            '#include <beginnormal_vertex>',
            `#include <beginnormal_vertex>
            objectNormal = tiaDeformEarNormal(objectNormal, position);`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vBaseBindPos = position;
            transformed = tiaDeformEarPos(transformed, position);`,
          );

      shader.fragmentShader =
        `varying vec3 vBaseBindPos;\n` +
        REFERENCE_COLOR_GRADE_GLSL +
        '\n' +
        ANATOMICAL_FUR_MASK_GLSL +
        '\n' +
        BROW_SDF_GLSL +
        '\n' +
        SMOOTH_FACE_SDF_GLSL +
        '\n' +
        shader.fragmentShader
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
            // Erase baked static GLB eyebrow into exact surrounding forehead blue BEFORE grading
            float _sdfBrowErase = 0.0;
            diffuseColor.rgb = tiaCleanRawStaticBrow(vBaseBindPos, diffuseColor.rgb, _sdfBrowErase);
            float _tiaFurMask = 0.0;
            float _tiaBlueMask = 0.0;
            float _tiaDarkFeature = 0.0;
            float _smoothFaceZone = tiaComputeSmoothFaceMask(vBaseBindPos);
            diffuseColor.rgb = tiaGradeReferenceColor(diffuseColor.rgb, _tiaFurMask, _tiaBlueMask, _tiaDarkFeature);
            // Soft pillowy undercoat shading (gentle depth, zero harsh crunch)
            diffuseColor.rgb *= mix(1.0, 0.91, _tiaFurMask * (1.0 - _smoothFaceZone * 0.75));
            // Analytical round, baby-smooth eyes, nose, smile & plush charcoal brows
            float _sdfEyeGlass = 0.0;
            float _sdfNoseSatin = 0.0;
            float _sdfSmileSmooth = 0.0;
            float _sdfCatchlight = 0.0;
            float _sdfBrowMask = 0.0;
            diffuseColor.rgb = tiaRefineSmoothFace(
              vBaseBindPos,
              diffuseColor.rgb,
              _sdfEyeGlass,
              _sdfNoseSatin,
              _sdfSmileSmooth,
              _sdfCatchlight,
              _sdfBrowMask
            );`,
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
            // Calibrated smooth surfaces: glossy glass eyes (0.06), satin charcoal nose (0.36), smooth smile (0.42), plush charcoal brows (0.90), velvet fur (0.92)
            float _baseRough = mix(0.92, 0.42, _tiaDarkFeature * (1.0 - _sdfBrowErase));
            _baseRough = mix(_baseRough, 0.92, _sdfBrowErase);
            _baseRough = mix(_baseRough, 0.42, _sdfSmileSmooth);
            _baseRough = mix(_baseRough, 0.90, _sdfBrowMask);
            _baseRough = mix(_baseRough, 0.36, _sdfNoseSatin);
            roughnessFactor = mix(_baseRough, 0.06, _sdfEyeGlass);`,
          )
          .replace(
            '#include <metalnessmap_fragment>',
            `#include <metalnessmap_fragment>
            metalnessFactor = 0.0;`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `vec3 _geomNormalSmooth = normal;
            #include <normal_fragment_maps>
            // Flatten normal-map bumps 100% on eyes, nose, smile & the entire erased baked brow ridge!
            float _sdfAnyFeature = clamp(_sdfEyeGlass + _sdfNoseSatin + _sdfSmileSmooth + _sdfBrowMask + _sdfBrowErase, 0.0, 1.0);
            float _flattenNormal = clamp(max(max(_smoothFaceZone, _sdfAnyFeature), _tiaDarkFeature * 0.92), 0.0, 1.0);
            normal = normalize(mix(normal, _geomNormalSmooth, _flattenNormal));`,
          )
          .replace(
            '#include <lights_physical_fragment>',
            `#include <lights_physical_fragment>
            #ifdef USE_SHEEN
              material.sheenColor *= (1.0 - _sdfBrowMask);
            #endif`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
            // Keep eye catchlights crisp & sparkly from every viewing angle
            totalEmissiveRadiance += vec3(0.38, 0.40, 0.44) * _sdfCatchlight;`,
          );
    };
    basePhysicalMat.customProgramCacheKey = () => 'tia-soft-base-expr-v18';
    basePhysicalMat.needsUpdate = true;
    baseMesh.material = basePhysicalMat;
    disposables.push(basePhysicalMat);
    if (origMat !== basePhysicalMat) {
      origMat.dispose();
    }
    if (baseMesh.geometry) {
      disposables.push(baseMesh.geometry);
    }

    // 2. Build 12 lightweight Lambert alpha-feathered skinned fur shells (single shared shader program!)
    const parent = baseMesh.parent;
    if (!parent) continue;

    for (let i = 1; i <= FUR_SHELL_COUNT; i++) {
      const h = i / FUR_SHELL_COUNT;
      const uTime = { value: 0 };
      timeUniforms.push(uTime);

      const shellMat = new THREE.MeshLambertMaterial({
        map: basePhysicalMat.map,
        reflectivity: 0.0,
        envMapIntensity: 0.0,
        side: THREE.FrontSide,
        transparent: true,
        depthWrite: false,
      });

      shellMat.onBeforeCompile = (shader) => {
        shader.uniforms.uShellHeight = { value: h };
        shader.uniforms.uFurLength = { value: BASE_FUR_LENGTH };
        shader.uniforms.uFurTex = { value: strandTex };
        shader.uniforms.uTime = uTime;
        shader.uniforms.uEarLeft = exprUniforms.uEarLeft;
        shader.uniforms.uEarRight = exprUniforms.uEarRight;
        shader.uniforms.uBrowRaise = exprUniforms.uBrowRaise;
        shader.uniforms.uBrowTilt = exprUniforms.uBrowTilt;
        shader.uniforms.uFurSway = furPhysicsUniforms.uFurSway;
        shader.uniforms.uFurAngular = furPhysicsUniforms.uFurAngular;
        shader.uniforms.uFurPuff = furPhysicsUniforms.uFurPuff;
        shader.uniforms.uFurWind = furPhysicsUniforms.uFurWind;
        shader.uniforms.uFurRipple = furPhysicsUniforms.uFurRipple;
        shader.uniforms.uFurRippleOrigin = furPhysicsUniforms.uFurRippleOrigin;

        shader.vertexShader =
          `
          uniform float uShellHeight;
          uniform float uFurLength;
          uniform float uTime;
          uniform vec3 uFurSway;
          uniform vec2 uFurAngular;
          uniform float uFurPuff;
          uniform float uFurWind;
          uniform vec2 uFurRipple;
          uniform vec2 uFurRippleOrigin;
          varying vec3 vBindPos;
          varying vec3 vBindNormal;
          varying float vFurLenScale;
          ${ANATOMICAL_FUR_MASK_GLSL}
          ${EAR_DEFORM_VERTEX_GLSL}
          ` +
          shader.vertexShader
            .replace(
              '#include <beginnormal_vertex>',
              `#include <beginnormal_vertex>
              objectNormal = tiaDeformEarNormal(objectNormal, position);`,
            )
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
              vBindPos = position;
              vBindNormal = normalize(normal);
              vFurLenScale = tiaComputeFurLengthScale(position);
              float _shellLen = uShellHeight * uFurLength * vFurLenScale;
              // Quadratic weight keeps roots 100% locked to the skin while tips sway & ripple naturally
              float _bendW = uShellHeight * uShellHeight;
              vec3 _combDroop = vec3(0.0, -0.22 * _bendW * _shellLen, 0.0);

              // Inertial lag from locomotion, hops, grabs & bounces
              vec3 _inertia = uFurSway * (_shellLen * 1.65 * _bendW);

              // Radial fluff puff (boop/hop apex) or gentle compression (head pat)
              vec3 _puffOffset = vBindNormal * (uFurPuff * 0.0075 * uShellHeight * vFurLenScale);

              // Angular whip on head yaw & cock speed (whips ear, cheek & crown fur outward)
              float _headMask = smoothstep(0.45, 0.72, position.y);
              float _earSideMask = smoothstep(0.16, 0.34, abs(position.x)) * _headMask;
              float _sideSign = position.x >= 0.0 ? 1.0 : -1.0;
              float _angYawWhip = -uFurAngular.x * (0.0085 * _headMask + 0.0065 * _earSideMask) * (0.6 + 0.6 * abs(position.z));
              float _angCockWhip = (uFurAngular.y * _sideSign * 0.0075 * _earSideMask) - uFurAngular.y * 0.003 * _headMask;
              vec3 _angularWhip = vec3(_angYawWhip, _angCockWhip, -abs(uFurAngular.x) * 0.0018 * _earSideMask) * _bendW * vFurLenScale;

              // Dynamic gentle breeze + running wind flutter
              float _windScale = (0.35 + uFurWind * 1.85) * _bendW * vFurLenScale;
              float _flutterX = sin(uTime * 3.1 + position.y * 9.5 + position.z * 7.0) * 0.0012
                + sin(uTime * 7.4 + position.x * 16.0 + position.y * 12.0) * 0.0005 * uFurWind;
              float _flutterY = cos(uTime * 2.6 + position.x * 8.5 + position.z * 6.0) * 0.0007;
              vec3 _windOffset = vec3(_flutterX, _flutterY, _flutterX * 0.45) * _windScale;

              // Localized touch/petting ripple wave radiating smoothly from touch point
              vec2 _ripDelta = position.xy - uFurRippleOrigin;
              float _ripDist = length(_ripDelta);
              vec2 _ripDir = _ripDelta / max(_ripDist, 0.001);
              float _ripWave = uFurRipple.x * sin(_ripDist * 26.0 - uFurRipple.y) * exp(-_ripDist * 3.8);
              vec3 _rippleOffset =
                vBindNormal * (_ripWave * _shellLen * 0.95) +
                vec3(_ripDir * (_ripWave * _shellLen * 0.45), 0.0);

              transformed +=
                vBindNormal * _shellLen +
                _combDroop +
                _inertia +
                _puffOffset +
                _angularWhip +
                _windOffset +
                _rippleOffset;
              transformed = tiaDeformEarPos(transformed, position);`,
            );

        shader.fragmentShader =
          `
          uniform float uShellHeight;
          uniform sampler2D uFurTex;
          uniform vec3 uFurSway;
          varying vec3 vBindPos;
          varying vec3 vBindNormal;
          varying float vFurLenScale;
          ${REFERENCE_COLOR_GRADE_GLSL}
          ${BROW_SDF_GLSL}

          vec3 tiaSampleTriplanarFur(vec3 p, vec3 n, float h) {
            vec3 w = abs(n);
            w = w * w * w;
            w /= (w.x + w.y + w.z + 0.0001);
            // Tiny cohesive offset + subtle sway keeps shells locked directly over root hairs (zero confetti slices!)
            vec2 swayUV = clamp(uFurSway.xy * 0.009, vec2(-0.012), vec2(0.012)) * h;
            vec3 sp = p * 8.6 + vec3(swayUV.x, h * 0.022 + swayUV.y, 0.0);
            vec3 tx = texture2D(uFurTex, sp.zy).rgb;
            vec3 ty = texture2D(uFurTex, sp.xz).rgb;
            vec3 tz = texture2D(uFurTex, sp.xy).rgb;
            return tx * w.x + ty * w.y + tz * w.z;
          }
          ` +
          shader.fragmentShader
            .replace(
              '#include <map_fragment>',
              `#include <map_fragment>
              // Erase baked static GLB eyebrow BEFORE grading so fur shells match surrounding forehead 100% seamlessly
              float _shellBrowErased = 0.0;
              diffuseColor.rgb = tiaCleanRawStaticBrow(vBindPos, diffuseColor.rgb, _shellBrowErased);

              float _tiaFurMask = 0.0;
              float _tiaBlueMask = 0.0;
              float _tiaDarkFeature = 0.0;
              diffuseColor.rgb = tiaGradeReferenceColor(diffuseColor.rgb, _tiaFurMask, _tiaBlueMask, _tiaDarkFeature);

              float _shellLiveBrow = tiaEvalAnimatedBrow(vBindPos);
              _tiaFurMask = max(_tiaFurMask, _shellLiveBrow);

              float _regionAllowed = _tiaFurMask * smoothstep(0.08, 0.42, vFurLenScale);
              if (_regionAllowed < 0.02) discard;

              vec3 _furSample = tiaSampleTriplanarFur(vBindPos, vBindNormal, uShellHeight);
              float _strandHeight = _furSample.r * _regionAllowed;
              float _strandTone = _furSample.g;

              // Sleek tapered wispy alpha profile calibrated for 12 cohesive layered shells
              float _cutoff = mix(0.08, 0.80, pow(uShellHeight, 0.80));
              float _softFiber = smoothstep(_cutoff - 0.11, _cutoff + 0.13, _strandHeight);
              float _tipFade = pow(1.0 - uShellHeight * 0.78, 0.74);
              float _finalAlpha = _softFiber * _tipFade * _regionAllowed * 0.82;
              if (_finalAlpha < 0.015) discard;

              diffuseColor.a = _finalAlpha;

              // Deeper root-to-tip AO creates layered 3D tuft depth matching reference koala fur
              float _ao = mix(0.56, 1.08, pow(uShellHeight, 0.72));
              float _tuftShade = mix(0.90, 1.10, _strandTone);
              vec3 _tipTint = mix(vec3(0.92, 0.90, 0.87), vec3(0.20, 0.39, 0.73), _tiaBlueMask);
              diffuseColor.rgb = diffuseColor.rgb * _ao * _tuftShade;
              diffuseColor.rgb = mix(diffuseColor.rgb, _tipTint, pow(uShellHeight, 1.75) * 0.18);
              // Soft dark-charcoal plush eyebrow hairs growing right out of his blue forehead fur!
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.025, 0.030) * _ao * _tuftShade, _shellLiveBrow);`,
            )
            .replace(
              '#include <emissivemap_fragment>',
              `#include <emissivemap_fragment>
              // Subtle velvety rim highlight on grazing silhouette angles (zero chalky glow)
              vec3 _viewDirV = normalize(vViewPosition);
              float _velvetFresnel = pow(1.0 - abs(dot(normalize(normal), _viewDirV)), 2.25);
              vec3 _rimTint = mix(vec3(0.62, 0.60, 0.58), vec3(0.16, 0.34, 0.69), _tiaBlueMask);
              totalEmissiveRadiance += _rimTint * _velvetFresnel * (0.018 + 0.062 * uShellHeight) * (1.0 - _shellLiveBrow * 0.85);`,
            );
      };

      // Single shared shader program cache key across all 12 shells
      shellMat.customProgramCacheKey = () => 'tia-soft-fur-shell-lambert-v18';
      shellMat.needsUpdate = true;
      disposables.push(shellMat);

      const shellMesh = new THREE.SkinnedMesh(baseMesh.geometry, shellMat);
      shellMesh.name = `${baseMesh.name || 'koala'}_fur_shell_${i}`;
      shellMesh.position.copy(baseMesh.position);
      shellMesh.quaternion.copy(baseMesh.quaternion);
      shellMesh.scale.copy(baseMesh.scale);
      shellMesh.bindMode = baseMesh.bindMode;
      shellMesh.bind(baseMesh.skeleton, baseMesh.bindMatrix);
      shellMesh.frustumCulled = false;
      shellMesh.castShadow = false;
      shellMesh.receiveShadow = false;
      shellMesh.renderOrder = i;

      parent.add(shellMesh);
    }
  }

  return {
    update(
      elapsed: number,
      expression?: FaceExpressionState,
      ears?: EarMotionState,
      furPhysics?: FurPhysicsState,
    ) {
      for (let i = 0; i < timeUniforms.length; i++) {
        timeUniforms[i].value = elapsed;
      }
      if (expression) {
        exprUniforms.uBlink.value = expression.blink;
        exprUniforms.uHappySquint.value = expression.happySquint;
        exprUniforms.uEyeLook.value.set(expression.eyeLookX, expression.eyeLookY);
        exprUniforms.uBrowRaise.value = expression.browRaise;
        exprUniforms.uBrowTilt.value = expression.browTilt;
        exprUniforms.uSmile.value = expression.smile;
        exprUniforms.uMouthOpen.value = expression.mouthOpen;
        exprUniforms.uBlush.value = expression.blush;
      }
      if (ears) {
        exprUniforms.uEarLeft.value.set(ears.leftFlap, ears.leftTwist, ears.leftPitch);
        exprUniforms.uEarRight.value.set(ears.rightFlap, ears.rightTwist, ears.rightPitch);
      }
      if (furPhysics) {
        furPhysicsUniforms.uFurSway.value.set(furPhysics.swayX, furPhysics.swayY, furPhysics.swayZ);
        furPhysicsUniforms.uFurAngular.value.set(furPhysics.angYawVel, furPhysics.angCockVel);
        furPhysicsUniforms.uFurPuff.value = furPhysics.puff;
        furPhysicsUniforms.uFurWind.value = furPhysics.wind;
        furPhysicsUniforms.uFurRipple.value.set(furPhysics.rippleAmp, furPhysics.ripplePhase);
        furPhysicsUniforms.uFurRippleOrigin.value.set(
          furPhysics.rippleSideX,
          furPhysics.rippleHeightY,
        );
      }
    },
    dispose() {
      disposables.forEach((d) => d.dispose());
      disposables.length = 0;
    },
  };
}
