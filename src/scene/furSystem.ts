import * as THREE from 'three';

/**
 * Generates a seamless 512x512 ultra-soft plush fur DataTexture:
 * - R: soft Gaussian downy hair strand field (0..1) for smooth feathered velvet blending
 * - G: subtle silky tonal shimmer across fine hair wisps (0..1)
 * - B: micro-fluff variation (0..1)
 */
function createSoftFurTexture(size = 512): THREE.DataTexture {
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

  // Stamp dense, ultra-fine, silky soft Gaussian fur fibers (no chunky spikes)
  const strandCount = 34000;
  for (let s = 0; s < strandCount; s++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const isSoftClump = s < 6500;
    const rx = isSoftClump ? 2.1 + rand() * 1.8 : 1.05 + rand() * 1.1;
    const ry = rx * (1.45 + rand() * 0.9);
    const peak = isSoftClump ? 0.55 + rand() * 0.42 : 0.48 + rand() * 0.52;
    const strandTone = 0.36 + rand() * 0.48;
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

      for (let x = minX; x <= maxX; x++) {
        const wx = ((x % size) + size) % size;
        const dx = (x - cx) / rx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1.0) continue;

        // Silky smooth bell-curve fiber profile for downy softness
        const falloff = (1.0 - d2) * (1.0 - d2);
        const h = peak * (0.28 + 0.72 * falloff);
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
 * Rich, darker plush linear-space color grading:
 * - Deep velvety royal-cobalt blue fur (darker, richer plush tone)
 * - Soft warm-ivory plush chest, cheeks & inner ears
 * - Silky-smooth deep charcoal nose and crisp dark eyebrows/claws
 */
const REFERENCE_COLOR_GRADE_GLSL = /* glsl */ `
vec3 tiaGradeReferenceColor(vec3 linRgb, out float outFurColorMask, out float outBlueMask, out float outDarkFeature) {
  float maxC = max(linRgb.r, max(linRgb.g, linRgb.b));
  float minC = min(linRgb.r, min(linRgb.g, linRgb.b));
  float sat = (maxC - minC) / (maxC + 0.001);

  // Dark features: smooth charcoal nose, eyebrows & claws
  outDarkFeature = 1.0 - smoothstep(0.03, 0.145, maxC);

  // Blue fur vs soft neutral-ivory belly/muzzle/inner-ears
  float blueExcess = linRgb.b - max(linRgb.r, linRgb.g * 0.9);
  outBlueMask = smoothstep(0.012, 0.085, blueExcess) * smoothstep(0.03, 0.11, maxC);
  float creamMask = (1.0 - outBlueMask) * smoothstep(0.16, 0.38, maxC) * (1.0 - smoothstep(0.26, 0.52, sat));

  outFurColorMask = clamp(outBlueMask + creamMask * 0.92, 0.0, 1.0) * (1.0 - outDarkFeature);

  // Balanced rich medium cornflower-cobalt plush blue (slightly lighter than deep royal)
  float luma = dot(linRgb, vec3(0.2126, 0.7152, 0.0722));
  float blueTone = clamp(pow(max(luma, 0.001), 0.94) * 1.30, 0.0, 1.0);
  vec3 refDeepBlue = vec3(0.012, 0.048, 0.205);
  vec3 refMidBlue  = vec3(0.036, 0.132, 0.435);
  vec3 refLitBlue  = vec3(0.078, 0.232, 0.605);
  vec3 refBlue = mix(refDeepBlue, refMidBlue, smoothstep(0.0, 0.55, blueTone));
  refBlue = mix(refBlue, refLitBlue, smoothstep(0.45, 1.0, blueTone));

  vec3 deepenedOrig = pow(max(linRgb, vec3(0.0001)), vec3(1.34)) * vec3(0.62, 0.76, 0.96);
  vec3 gradedBlue = mix(deepenedOrig, refBlue, 0.72);
  float gbLuma = dot(gradedBlue, vec3(0.2126, 0.7152, 0.0722));
  gradedBlue = mix(vec3(gbLuma), gradedBlue, 1.16);

  // Soft plush ivory-cream belly & muzzle
  vec3 gradedCream = pow(max(linRgb, vec3(0.0001)), vec3(1.12)) * vec3(0.87, 0.88, 0.90);

  // Smooth deep charcoal nose & dark brows/claws
  vec3 gradedDark = pow(max(linRgb, vec3(0.0001)), vec3(1.55)) * 0.38;

  vec3 res = mix(linRgb, gradedBlue, outBlueMask);
  res = mix(res, gradedCream, creamMask);
  res = mix(res, gradedDark, outDarkFeature);
  return clamp(res, 0.0, 1.0);
}
`;

/**
 * Shared bind-space anatomical mask:
 * - Returns silky-smooth 0% fur over eyes, eyelids, nose, and smile mouth
 * - Keeps body fur downy & cushion-soft with extra feathery ear & crown halos
 */
const ANATOMICAL_FUR_MASK_GLSL = /* glsl */ `
float tiaComputeSmoothFaceMask(vec3 bindPos) {
  float ax = abs(bindPos.x);

  // Generous smooth eye + eyelid socket zone
  vec3 eyeDelta = vec3((ax - 0.095) / 0.092, (bindPos.y - 0.715) / 0.095, (bindPos.z - 0.205) / 0.13);
  float eyeMask = 1.0 - smoothstep(0.58, 1.15, length(eyeDelta));

  // Smooth koala nose zone
  vec3 noseDelta = vec3(ax / 0.088, (bindPos.y - 0.648) / 0.095, (bindPos.z - 0.225) / 0.13);
  float noseMask = 1.0 - smoothstep(0.60, 1.15, length(noseDelta));

  // Smooth smile / lip zone
  vec3 mouthDelta = vec3(ax / 0.115, (bindPos.y - 0.572) / 0.075, (bindPos.z - 0.21) / 0.12);
  float mouthMask = 1.0 - smoothstep(0.60, 1.12, length(mouthDelta));

  return clamp(max(eyeMask, max(noseMask, mouthMask)), 0.0, 1.0);
}

float tiaComputeFurLengthScale(vec3 bindPos) {
  float ax = abs(bindPos.x);

  // Feathery soft ear fluff halo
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

  float faceProtect = clamp(tiaComputeSmoothFaceMask(bindPos) + clawClear * 0.72, 0.0, 1.0);
  float baseLen = 0.88 + earBoost * 0.54 + crownBoost * 0.34 + chestBoost * 0.16;
  return baseLen * (1.0 - faceProtect);
}
`;

export interface FurSystemHandle {
  update: (elapsed: number) => void;
  dispose: () => void;
}

const FUR_SHELL_COUNT = 12;
const BASE_FUR_LENGTH = 0.019;

/**
 * Upgrades the loaded Meshy koala SkinnedMesh with:
 * 1. Silky-smooth nose & eyes (zero normal-map bumpiness on facial features) + pillowy plush velvet base body
 * 2. 12 feathered alpha-blended skinned fur shells for an ultra-soft, downy, huggable plush finish
 */
export function attachPlushFurSystem(
  model: THREE.Object3D,
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
): FurSystemHandle {
  const disposables: Array<{ dispose: () => void }> = [];
  const timeUniforms: Array<{ value: number }> = [];

  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
  const strandTex = createSoftFurTexture(512);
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

    // 1. Base Mesh: rich darker royal-blue velvet body + recessed circular sockets for 3D round eyes + baby-smooth nose
    const basePhysicalMat = new THREE.MeshPhysicalMaterial({
      map: origMat.map,
      normalMap: origMat.normalMap,
      // Keep normal map super gentle on the body so he feels soft & smooth, never bumpy/crunchy
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: origMat.roughnessMap,
      metalnessMap: origMat.metalnessMap,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.29,
      sheen: 0.56,
      sheenRoughness: 0.73,
      sheenColor: new THREE.Color(0x5b92e0),
      clearcoat: 0.0,
      side: THREE.FrontSide,
    });

    basePhysicalMat.onBeforeCompile = (shader) => {
      shader.vertexShader =
        `varying vec3 vBaseBindPos;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBaseBindPos = position;`,
        );

      shader.fragmentShader =
        `varying vec3 vBaseBindPos;\n` +
        REFERENCE_COLOR_GRADE_GLSL +
        '\n' +
        ANATOMICAL_FUR_MASK_GLSL +
        '\n' +
        shader.fragmentShader
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
            float _tiaFurMask = 0.0;
            float _tiaBlueMask = 0.0;
            float _tiaDarkFeature = 0.0;
            float _smoothFaceZone = tiaComputeSmoothFaceMask(vBaseBindPos);
            diffuseColor.rgb = tiaGradeReferenceColor(diffuseColor.rgb, _tiaFurMask, _tiaBlueMask, _tiaDarkFeature);
            // Soft pillowy undercoat shading (gentle depth, zero harsh crunch)
            diffuseColor.rgb *= mix(1.0, 0.88, _tiaFurMask * (1.0 - _smoothFaceZone * 0.6));`,
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
            // Silky-smooth satin charcoal nose vs glossy marble-smooth eyes vs plush matte velvet body
            float _noseZone = (1.0 - smoothstep(0.045, 0.095, abs(vBaseBindPos.x))) *
                              smoothstep(0.57, 0.64, vBaseBindPos.y) *
                              (1.0 - smoothstep(0.71, 0.78, vBaseBindPos.y)) *
                              smoothstep(0.17, 0.23, vBaseBindPos.z);
            float _darkRough = mix(0.14, 0.42, _noseZone);
            roughnessFactor = mix(0.92, _darkRough, _tiaDarkFeature);`,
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
            // Flatten normal-map bumps completely on nose, eyes & mouth so they render baby-smooth!
            float _flattenNormal = clamp(max(_smoothFaceZone, _tiaDarkFeature * 0.92), 0.0, 1.0);
            normal = normalize(mix(normal, _geomNormalSmooth, _flattenNormal));`,
          );
    };
    basePhysicalMat.customProgramCacheKey = () => 'tia-soft-base-v7';
    basePhysicalMat.needsUpdate = true;
    baseMesh.material = basePhysicalMat;
    disposables.push(basePhysicalMat);
    if (origMat !== basePhysicalMat) {
      origMat.dispose();
    }
    if (baseMesh.geometry) {
      disposables.push(baseMesh.geometry);
    }

    // 2. Build 12 ultra-soft alpha-feathered skinned fur shells (strict inside-out blending, zero crunchy edges!)
    const parent = baseMesh.parent;
    if (!parent) continue;

    for (let i = 1; i <= FUR_SHELL_COUNT; i++) {
      const h = i / FUR_SHELL_COUNT;
      const uTime = { value: 0 };
      timeUniforms.push(uTime);

      const shellMat = new THREE.MeshStandardMaterial({
        map: basePhysicalMat.map,
        roughness: 0.96,
        metalness: 0.0,
        envMapIntensity: 0.2,
        side: THREE.FrontSide,
        transparent: true,
        depthWrite: false,
      });

      shellMat.onBeforeCompile = (shader) => {
        shader.uniforms.uShellHeight = { value: h };
        shader.uniforms.uFurLength = { value: BASE_FUR_LENGTH };
        shader.uniforms.uFurTex = { value: strandTex };
        shader.uniforms.uTime = uTime;

        shader.vertexShader =
          `
          uniform float uShellHeight;
          uniform float uFurLength;
          uniform float uTime;
          varying vec3 vBindPos;
          varying vec3 vBindNormal;
          varying float vFurLenScale;
          ${ANATOMICAL_FUR_MASK_GLSL}
          ` +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vBindPos = position;
            vBindNormal = normalize(normal);
            vFurLenScale = tiaComputeFurLengthScale(position);
            float _shellLen = uShellHeight * uFurLength * vFurLenScale;
            vec3 _combDroop = vec3(0.0, -0.24 * uShellHeight * uShellHeight * _shellLen, 0.0);
            float _breeze = sin(uTime * 2.0 + position.x * 8.0 + position.y * 6.0) * 0.001 * uShellHeight * uShellHeight;
            transformed += vBindNormal * _shellLen + _combDroop + vec3(_breeze, 0.0, _breeze * 0.5);`,
          );

        shader.fragmentShader =
          `
          uniform float uShellHeight;
          uniform sampler2D uFurTex;
          varying vec3 vBindPos;
          varying vec3 vBindNormal;
          varying float vFurLenScale;
          ${REFERENCE_COLOR_GRADE_GLSL}

          vec3 tiaSampleTriplanarFur(vec3 p, vec3 n, float h) {
            vec3 w = abs(n);
            w = pow(w, vec3(3.0));
            w /= (w.x + w.y + w.z + 0.0001);
            // Finer plush hair density (8.2x) for silky cashmere softness instead of coarse spikes
            vec3 sp = p * 8.2 + vec3(0.0, h * 0.12, 0.0);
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
              float _tiaFurMask = 0.0;
              float _tiaBlueMask = 0.0;
              float _tiaDarkFeature = 0.0;
              diffuseColor.rgb = tiaGradeReferenceColor(diffuseColor.rgb, _tiaFurMask, _tiaBlueMask, _tiaDarkFeature);

              float _regionAllowed = _tiaFurMask * smoothstep(0.08, 0.42, vFurLenScale);
              if (_regionAllowed < 0.02) discard;

              vec3 _furSample = tiaSampleTriplanarFur(vBindPos, vBindNormal, uShellHeight);
              float _strandHeight = _furSample.r * _regionAllowed;
              float _strandTone = _furSample.g;

              // Ultra-soft feathered alpha taper (silky downy blur instead of hard spiky cutouts!)
              float _cutoff = mix(0.12, 0.72, pow(uShellHeight, 0.85));
              float _softFiber = smoothstep(_cutoff - 0.14, _cutoff + 0.18, _strandHeight);
              float _tipFade = pow(1.0 - uShellHeight * 0.86, 0.82);
              float _finalAlpha = _softFiber * _tipFade * _regionAllowed * 0.68;
              if (_finalAlpha < 0.015) discard;

              diffuseColor.a = _finalAlpha;

              // Rich velvety root-to-tip depth with medium cornflower-cobalt tips
              float _ao = mix(0.76, 1.06, pow(uShellHeight, 0.72));
              float _tuftShade = mix(0.95, 1.05, _strandTone);
              vec3 _tipTint = mix(vec3(0.88, 0.90, 0.93), vec3(0.105, 0.275, 0.665), _tiaBlueMask);
              diffuseColor.rgb = diffuseColor.rgb * _ao * _tuftShade;
              diffuseColor.rgb = mix(diffuseColor.rgb, _tipTint, pow(uShellHeight, 1.9) * 0.14);`,
            )
            .replace(
              '#include <emissivemap_fragment>',
              `#include <emissivemap_fragment>
              // Soft velvety cobalt halo on grazing silhouette angles
              vec3 _viewDirV = normalize(vViewPosition);
              float _velvetFresnel = pow(1.0 - abs(dot(normalize(normal), _viewDirV)), 2.25);
              vec3 _rimTint = mix(vec3(0.52, 0.55, 0.62), vec3(0.088, 0.235, 0.61), _tiaBlueMask);
              totalEmissiveRadiance += _rimTint * _velvetFresnel * (0.017 + 0.062 * uShellHeight);`,
            );
      };

      shellMat.customProgramCacheKey = () => `tia-soft-fur-shell-v7-${i}`;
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
      shellMesh.receiveShadow = !isSoftwareGl;
      shellMesh.renderOrder = i;

      parent.add(shellMesh);
    }
  }

  return {
    update(elapsed: number) {
      for (let i = 0; i < timeUniforms.length; i++) {
        timeUniforms[i].value = elapsed;
      }
    },
    dispose() {
      disposables.forEach((d) => d.dispose());
      disposables.length = 0;
    },
  };
}
