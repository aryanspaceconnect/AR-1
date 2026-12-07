import * as THREE from 'three';
import type { ProceduralTexturePack } from './proceduralTextures';
import type { Vec3 } from '../vision/handKinematics';

export interface BlipDisintegrationSystem {
  group: THREE.Group;
  /** Fires the golden snap shockwave and releases volumetric ember-to-ash dust clouds from target origins */
  triggerBlip: (
    snapOrigin: Vec3,
    targetPositions: Vec3[],
    stoneColorHex: number,
    severityNorm: number,
  ) => void;
  update: (dtSec: number, elapsedSec: number, pixelRatio: number) => { flashIntensity: number };
  dispose: () => void;
}

/**
 * Avengers: Infinity War / Endgame Blip Disintegration System.
 * 1. Radial golden-white cosmic shockwave torus & plasma wave ring expanding from thumb-middle snap point.
 * 2. 4,200 anisotropic GPU-advected ash flakes released directly from disintegrating objects,
 *    governed by turbulent wind-shear curl-noise equations:
 *      x(t) = x0 + u_wind * t^1.35 + kappa * curl(x0, t) * t + 0.5 * g_buoy * t^2
 *    transitioning smoothly from incandescent ember -> burnt charcoal -> silver-grey ash drift.
 */
export function createBlipDisintegrationSystem(
  scene: THREE.Scene,
  textures: ProceduralTexturePack,
  flakeCount = 4200,
): BlipDisintegrationSystem {
  const group = new THREE.Group();
  group.name = 'BlipDisintegrationSystem';
  scene.add(group);

  // 1. Expanding Cosmic Snap Shockwave Ring
  const waveGeo = new THREE.RingGeometry(0.015, 0.065, 48, 2);
  const waveMat = new THREE.ShaderMaterial({
    uniforms: {
      uProgress: { value: 1.0 },
      uColor: { value: new THREE.Color(0xffda3b) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float fade = pow(1.0 - uProgress, 1.6);
        float ring = sin(vUv.y * 3.14159);
        vec3 core = mix(uColor, vec3(1.0, 0.98, 0.9), 0.58);
        float alpha = clamp(ring * fade * 1.2, 0.0, 1.0);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(core * 2.1, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const waveRing = new THREE.Mesh(waveGeo, waveMat);
  waveRing.visible = false;
  waveRing.renderOrder = 4;
  group.add(waveRing);

  // 2. Volumetric Blip Ash Flake Field
  const origins = new Float32Array(flakeCount * 3);
  const seeds = new Float32Array(flakeCount * 3);
  const delays = new Float32Array(flakeCount);
  const sizes = new Float32Array(flakeCount);

  let rng = 2019;
  const rand = () => {
    rng = (rng * 16807) % 2147483647;
    return (rng - 1) / 2147483646;
  };
  for (let i = 0; i < flakeCount; i++) {
    origins[i * 3] = 0;
    origins[i * 3 + 1] = 0;
    origins[i * 3 + 2] = -2;
    seeds[i * 3] = rand() * 2 - 1;
    seeds[i * 3 + 1] = rand() * 2 - 1;
    seeds[i * 3 + 2] = rand() * 2 - 1;
    delays[i] = rand() * 1.4;
    sizes[i] = 0.55 + rand() * 1.65;
  }

  const ashGeo = new THREE.BufferGeometry();
  ashGeo.setAttribute('position', new THREE.BufferAttribute(origins, 3));
  ashGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  ashGeo.setAttribute('aDelay', new THREE.BufferAttribute(delays, 1));
  ashGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const ashMat = new THREE.ShaderMaterial({
    uniforms: {
      uBlipAge: { value: 99.0 },
      uSeverity: { value: 0.85 },
      uStoneColor: { value: new THREE.Color(0xffda3b) },
      uPixelRatio: { value: 1 },
      uSprite: { value: textures.ashFlakeSprite },
    },
    vertexShader: `
      uniform float uBlipAge;
      uniform float uSeverity;
      uniform float uPixelRatio;

      attribute vec3 aSeed;
      attribute float aDelay;
      attribute float aSize;

      varying float vLife;
      varying float vEmber;
      varying float vSeed;

      vec3 windCurl(vec3 p, float t) {
        vec3 q = p * 5.2 + vec3(t * 0.9, t * 0.5, -t * 0.7);
        return vec3(
          sin(q.y * 1.3 + t) - cos(q.z * 1.1),
          sin(q.z * 1.4 - t) - cos(q.x * 1.2),
          sin(q.x * 1.2 + t * 0.8) - cos(q.y * 1.3)
        );
      }

      void main() {
        float tLoc = uBlipAge - aDelay;
        float duration = 2.6 + uSeverity * 1.2;
        vLife = clamp(tLoc / duration, 0.0, 1.0);
        vSeed = aSeed.x;

        if (tLoc <= 0.0 || vLife >= 1.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          vEmber = 0.0;
          return;
        }

        // Avengers Blip wind-advected ash equation:
        // Prevailing diagonal cross-wind + buoyant thermal lift + turbulent curl vortices
        float speed = 0.24 + uSeverity * 0.22;
        vec3 windDir = normalize(vec3(0.78 + aSeed.x * 0.18, 0.44 + aSeed.y * 0.16, 0.12 + aSeed.z * 0.22));
        vec3 turbulence = windCurl(position + aSeed * 0.35, tLoc) * (0.048 + uSeverity * 0.035);

        vec3 drifted = position
          + windDir * (speed * pow(tLoc, 1.32))
          + turbulence * tLoc
          + vec3(0.0, 0.065 * tLoc * tLoc, 0.0)
          + aSeed * (0.015 * tLoc);

        vec4 mvPos = modelViewMatrix * vec4(drifted, 1.0);
        gl_Position = projectionMatrix * mvPos;

        // Freshly detaching flakes glow orange-gold ember briefly before cooling to charcoal & grey ash
        vEmber = exp(-tLoc * 7.8);

        float sizeGrow = 0.65 + smoothstep(0.0, 0.22, vLife) * 0.45 - smoothstep(0.6, 1.0, vLife) * 0.45;
        float px = (5.4 * aSize * sizeGrow) * uPixelRatio / max(-mvPos.z, 0.24);
        gl_PointSize = clamp(px, 1.5, 16.5);
      }
    `,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform vec3 uStoneColor;

      varying float vLife;
      varying float vEmber;
      varying float vSeed;

      void main() {
        if (vLife <= 0.001 || vLife >= 0.999) discard;
        vec4 tex = texture2D(uSprite, gl_PointCoord);
        if (tex.a < 0.1) discard;

        // Ember glow -> dark charred carbon -> pale drifting silver-grey ash
        vec3 emberCol = mix(vec3(1.0, 0.45, 0.1), uStoneColor, 0.25) * 1.65;
        vec3 charcoal = vec3(0.14, 0.13, 0.13);
        vec3 paleAsh = vec3(0.58, 0.56, 0.53);

        vec3 ashShade = mix(charcoal, paleAsh, clamp(vLife * 1.25 + vSeed * 0.22, 0.0, 1.0));
        vec3 col = mix(ashShade, emberCol, clamp(vEmber * 1.05, 0.0, 0.95));

        float alpha = tex.a * smoothstep(0.0, 0.06, vLife) * (1.0 - smoothstep(0.58, 1.0, vLife)) * 0.9;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const ashPoints = new THREE.Points(ashGeo, ashMat);
  ashPoints.frustumCulled = false;
  ashPoints.renderOrder = 5;
  group.add(ashPoints);

  let blipAge = 99;
  let waveDuration = 0.95;
  let activeSeverity = 0.85;

  const triggerBlip = (
    snapOrigin: Vec3,
    targetPositions: Vec3[],
    stoneColorHex: number,
    severityNorm: number,
  ) => {
    blipAge = 0;
    activeSeverity = THREE.MathUtils.clamp(severityNorm, 0.25, 1.0);
    waveDuration = 0.75 + activeSeverity * 0.45;

    waveRing.position.set(snapOrigin.x, snapOrigin.y, snapOrigin.z);
    waveRing.scale.setScalar(1);
    waveRing.visible = true;
    waveMat.uniforms.uColor.value.setHex(stoneColorHex);
    waveMat.uniforms.uProgress.value = 0;

    ashMat.uniforms.uStoneColor.value.setHex(stoneColorHex);
    ashMat.uniforms.uSeverity.value = activeSeverity;
    ashMat.uniforms.uBlipAge.value = 0;

    // Seed ash flake origins across all disintegrating relics + subtle ambient field around snap
    const sources: Vec3[] =
      targetPositions.length > 0
        ? targetPositions
        : [
            { x: snapOrigin.x - 0.16, y: snapOrigin.y + 0.08, z: snapOrigin.z - 0.08 },
            { x: snapOrigin.x + 0.18, y: snapOrigin.y + 0.05, z: snapOrigin.z - 0.1 },
            { x: snapOrigin.x, y: snapOrigin.y + 0.16, z: snapOrigin.z - 0.14 },
          ];

    const posAttr = ashGeo.getAttribute('position') as THREE.BufferAttribute;
    const delayAttr = ashGeo.getAttribute('aDelay') as THREE.BufferAttribute;

    for (let i = 0; i < flakeCount; i++) {
      const src = sources[i % sources.length];
      // Cluster flakes in volumetric crystal shells around each disintegrating object
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      const r = 0.015 + Math.pow(rand(), 0.55) * 0.072;
      const ox = src.x + r * Math.sin(phi) * Math.cos(theta);
      const oy = src.y + r * Math.cos(phi);
      const oz = src.z + r * Math.sin(phi) * Math.sin(theta);

      posAttr.setXYZ(i, ox, oy, oz);
      // Directional peel delay: objects disintegrate from upper-right edge inward like Endgame Blip
      const edgePeel = THREE.MathUtils.clamp((0.08 - (ox - src.x)) * 4.5, 0, 0.75);
      const distFromSnap = Math.hypot(src.x - snapOrigin.x, src.y - snapOrigin.y, src.z - snapOrigin.z);
      delayAttr.setX(i, distFromSnap * 0.4 + edgePeel + rand() * 0.35);
    }

    posAttr.needsUpdate = true;
    delayAttr.needsUpdate = true;
  };

  const update = (dtSec: number, _elapsedSec: number, pixelRatio: number) => {
    ashMat.uniforms.uPixelRatio.value = pixelRatio;

    if (blipAge < 6.0) {
      blipAge += dtSec;
      ashMat.uniforms.uBlipAge.value = blipAge;

      const waveP = THREE.MathUtils.clamp(blipAge / waveDuration, 0, 1);
      if (waveP < 1) {
        waveRing.visible = true;
        waveMat.uniforms.uProgress.value = waveP;
        const radiusScale = 1 + Math.pow(waveP, 0.65) * (14 + activeSeverity * 12);
        waveRing.scale.setScalar(radiusScale);
      } else {
        waveRing.visible = false;
      }

      // Brief cinematic white-gold flash peak right at t = 0..0.38s
      const flashIntensity =
        blipAge < 0.48
          ? Math.exp(-blipAge * 7.5) * (0.45 + activeSeverity * 0.45)
          : 0;
      return { flashIntensity };
    }

    waveRing.visible = false;
    return { flashIntensity: 0 };
  };

  const dispose = () => {
    waveGeo.dispose();
    waveMat.dispose();
    ashGeo.dispose();
    ashMat.dispose();
    scene.remove(group);
  };

  return { group, triggerBlip, update, dispose };
}
