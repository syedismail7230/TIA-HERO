import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function createSoftContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.04,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0, 'rgba(20, 38, 68, 0.32)');
  grad.addColorStop(0.42, 'rgba(20, 38, 68, 0.14)');
  grad.addColorStop(0.75, 'rgba(20, 38, 68, 0.03)');
  grad.addColorStop(1, 'rgba(20, 38, 68, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class StudioStage {
  public readonly stageGroup = new THREE.Group();
  private readonly envTexture: THREE.Texture;

  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly cursorLight: THREE.PointLight;

  private readonly contactShadowMesh: THREE.Mesh;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;

  private readonly disposables: Array<{ dispose: () => void }> = [];

  private cursorLightX = 1.2;
  private cursorLightY = 1.6;
  private cursorLightZ = 2.4;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
  ) {
    // Transparent canvas over pure #FFFFFF HTML backdrop keeps background true white
    scene.background = null;
    scene.fog = null;

    // Studio IBL for eye catchlights & subtle fur highlights (calibrated low via envMapIntensity on mesh)
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envTexture = pmremGenerator.fromScene(roomEnv, 0.04).texture;
    scene.environment = this.envTexture;
    roomEnv.dispose();
    pmremGenerator.dispose();
    this.disposables.push(this.envTexture);

    // 1. Directional Sculpting Key Light (soft plush modeling without harsh contrast or wash-out)
    this.keyLight = new THREE.DirectionalLight(0xfffdf8, 1.50);
    this.keyLight.position.set(2.9, 4.6, 4.0);
    if (!isSoftwareGl) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(512, 512);
      this.keyLight.shadow.camera.near = 0.5;
      this.keyLight.shadow.camera.far = 16;
      const d = 3.6;
      this.keyLight.shadow.camera.left = -d;
      this.keyLight.shadow.camera.right = d;
      this.keyLight.shadow.camera.top = d;
      this.keyLight.shadow.camera.bottom = -d;
      this.keyLight.shadow.bias = -0.0004;
      this.keyLight.shadow.normalBias = 0.02;
      this.keyLight.shadow.radius = 4.2;
    }
    scene.add(this.keyLight);

    // 2. Soft Sky-Tinted Fill Light (buttery soft shadow wrap on plush body)
    this.fillLight = new THREE.DirectionalLight(0xe2efff, 0.48);
    this.fillLight.position.set(-3.4, 2.5, 3.2);
    scene.add(this.fillLight);

    // 3. Soft Hemisphere Wrap for pillowy plush contours
    this.hemiLight = new THREE.HemisphereLight(0xf8fbff, 0x7d9fca, 0.48);
    scene.add(this.hemiLight);

    // 4. Soft Back Rim Light for downy halo separation against pure white
    this.rimLight = new THREE.DirectionalLight(0xdbeeff, 0.86);
    this.rimLight.position.set(-0.3, 3.4, -3.6);
    scene.add(this.rimLight);

    // 5. Subtle Cursor-Reactive Highlight Light
    this.cursorLight = new THREE.PointLight(0xe8f3ff, 0.24, 7.5, 2.0);
    this.cursorLight.position.set(1.2, 1.6, 2.4);
    scene.add(this.cursorLight);

    // Invisible Shadow-Catcher Floor (casts crisp shadow onto pure white with zero seam or visible markers)
    const shadowFloorGeo = new THREE.PlaneGeometry(16, 16);
    const shadowFloorMat = new THREE.ShadowMaterial({
      color: 0x1a3150,
      opacity: 0.14,
    });
    const shadowFloor = new THREE.Mesh(shadowFloorGeo, shadowFloorMat);
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.position.y = 0;
    shadowFloor.receiveShadow = !isSoftwareGl;
    this.stageGroup.add(shadowFloor);

    // Soft radial contact shadow directly beneath his feet
    const shadowTex = createSoftContactShadowTexture();
    const contactGeo = new THREE.PlaneGeometry(1.28, 1.2);
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.contactShadowMesh = new THREE.Mesh(contactGeo, this.contactShadowMat);
    this.contactShadowMesh.rotation.x = -Math.PI / 2;
    this.contactShadowMesh.position.y = 0.003;
    this.stageGroup.add(this.contactShadowMesh);

    scene.add(this.stageGroup);

    this.disposables.push(
      shadowFloorGeo,
      shadowFloorMat,
      shadowTex,
      contactGeo,
      this.contactShadowMat,
    );
  }

  public update(
    dt: number,
    renderer: THREE.WebGLRenderer,
    cursorX: number,
    cursorY: number,
    charX: number,
    charZ: number,
    charLiftY: number,
    hoverBlend: number,
    excited: number,
  ): void {
    const safeDt = Math.min(dt, 0.05);
    // Balanced exposure keeps sky-cornflower blue rich and warm ivory belly soft
    renderer.toneMappingExposure = 0.94;

    const targetLightX = charX + cursorX * 2.1;
    const targetLightY = 1.35 + cursorY * 1.1;
    const targetLightZ = charZ + 2.2;
    this.cursorLightX = THREE.MathUtils.damp(this.cursorLightX, targetLightX, 5.5, safeDt);
    this.cursorLightY = THREE.MathUtils.damp(this.cursorLightY, targetLightY, 5.5, safeDt);
    this.cursorLightZ = THREE.MathUtils.damp(this.cursorLightZ, targetLightZ, 5.5, safeDt);
    this.cursorLight.position.set(this.cursorLightX, this.cursorLightY, this.cursorLightZ);
    this.cursorLight.intensity = 0.24 + hoverBlend * 0.22 + excited * 0.16;

    // Contact shadow tracks feet cleanly and softens slightly during hops
    this.contactShadowMesh.position.x = charX;
    this.contactShadowMesh.position.z = charZ;
    const liftFactor = THREE.MathUtils.clamp(charLiftY / 0.28, 0, 1);
    const shadowScale = 1 - liftFactor * 0.14;
    this.contactShadowMesh.scale.set(shadowScale, shadowScale, 1);
    this.contactShadowMat.opacity = 0.94 * (1 - liftFactor * 0.36);
  }

  public dispose(): void {
    this.disposables.forEach((item) => item.dispose());
    this.disposables.length = 0;
  }
}
