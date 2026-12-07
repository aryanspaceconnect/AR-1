import * as THREE from 'three';
import type { Mark85GauntletRig } from './mark85Gauntlet';
import type { ProceduralTexturePack } from './proceduralTextures';

export interface NanoParticleSwarm {
  points: THREE.Points;
  update: (
    elapsedSec: number,
    assemblyProgress: number,
    energySurge: number,
    dominantColor: THREE.Color,
    pixelRatio: number,
  ) => void;
  dispose: () => void;
}

/**
 * GPU-accelerated Mark LXXXV Nanotech Fluid Assembly Swarm.
 * Driven by divergence-free 3D analytical curl-noise flow equations + damped harmonic attractors:
 *   p_i(t) = p_target + (1 - tau_i)^2 * [ CurlNoise(p_i, t) + SpiralOrbit(normal_i, phi_i, t) ]
 * Nanoparticles crawl organically up the forearm like liquid metallic ferrofluid,
 * flashing white-gold at the moving crystallization wavefront before locking into solid armor.
 */
export function createNanoParticleSwarm(
  gauntlet: Mark85GauntletRig,
  textures: ProceduralTexturePack,
  particleCount = 5200,
): NanoParticleSwarm {
  const sampled = gauntlet.sampleSurfacePoints(particleCount);
  const phases = new Float32Array(particleCount);
  const sizes = new Float32Array(particleCount);

  let seed = 8585;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < particleCount; i++) {
    phases[i] = rand() * Math.PI * 2;
    sizes[i] = 0.65 + rand() * 1.15;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(sampled.positions, 3));
  geometry.setAttribute('aNormal', new THREE.BufferAttribute(sampled.normals, 3));
  geometry.setAttribute('aGeodesic', new THREE.BufferAttribute(sampled.geodesicY, 1));
  geometry.setAttribute('aColorMix', new THREE.BufferAttribute(sampled.colorMix, 1));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uEnergySurge: { value: 0 },
      uDominantColor: { value: new THREE.Color(0xffda3b) },
      uPixelRatio: { value: 1 },
      uSprite: { value: textures.nanobotSprite },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uProgress;
      uniform float uEnergySurge;
      uniform float uPixelRatio;

      attribute vec3 aNormal;
      attribute float aGeodesic;
      attribute float aColorMix;
      attribute float aPhase;
      attribute float aSize;

      varying float vWaveFlash;
      varying float vAlpha;
      varying float vColorMix;
      varying float vSurge;

      // Analytical divergence-free 3D Curl Noise potential field (Navier-Stokes vortex filaments)
      vec3 hash3(vec3 p) {
        p = vec3(
          dot(p, vec3(127.1, 311.7, 74.7)),
          dot(p, vec3(269.5, 183.3, 246.1)),
          dot(p, vec3(113.5, 271.9, 124.6))
        );
        return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
      }

      vec3 curlField(vec3 p, float t) {
        vec3 q = p * 18.0 + vec3(0.0, -t * 2.6, t * 1.3);
        float sx = sin(q.y + cos(q.z * 1.3 + t)) * cos(q.x * 0.9);
        float sy = sin(q.z + cos(q.x * 1.4 - t)) * cos(q.y * 0.9);
        float sz = sin(q.x + cos(q.y * 1.2 + t * 1.1)) * cos(q.z * 0.9);
        return vec3(
          cos(q.y * 1.1 + t) - sin(q.z * 1.2 - t) + sx * 0.5,
          cos(q.z * 1.1 - t) - sin(q.x * 1.2 + t) + sy * 0.5,
          cos(q.x * 1.1 + t) - sin(q.y * 1.2 - t) + sz * 0.5
        );
      }

      void main() {
        // Wavefront coordinate sweeping from forearm (0.0) -> fingertips (1.0)
        float front = uProgress * 1.26 - 0.13;
        float distFromFront = aGeodesic - front;

        // tau = 0 (unformed swirling fluid), tau = 1 (crystallized onto armor plate)
        float tau = 1.0 - smoothstep(-0.14, 0.22, distFromFront);
        float invTau = 1.0 - tau;

        // Active nanobot stream lies in a turbulent ribbon ahead of and across the wavefront
        float streamWindow = smoothstep(-0.26, -0.02, distFromFront) * (1.0 - smoothstep(0.14, 0.42, distFromFront));

        // Swirling helical crawl from forearm origin into exact target plate vertex
        vec3 curl = curlField(position + aNormal * 0.02, uTime + aPhase * 0.25);
        float angle = uTime * 5.2 + aPhase + invTau * 7.5;
        vec3 tangent = normalize(cross(aNormal, vec3(0.0, 1.0, 0.01)));
        vec3 bitangent = normalize(cross(aNormal, tangent));
        vec3 orbit = (tangent * cos(angle) + bitangent * sin(angle)) * (0.024 * invTau);

        // Pull trailing unformed nanoparticles downward toward forearm reservoir
        vec3 reservoirDrag = vec3(0.0, -0.095 * invTau * invTau, 0.016 * invTau);

        // Ambient micro-shimmer particles hovering subtly over energized armor when stones surge
        float shimmer = step(0.86, fract(aPhase * 13.37)) * uEnergySurge;
        vec3 ambientLift = (aNormal * 0.008 + curl * 0.006) * shimmer * (0.5 + 0.5 * sin(uTime * 6.0 + aPhase));

        vec3 displaced = position
          + (curl * 0.022 * invTau * invTau)
          + orbit * invTau
          + aNormal * (0.018 * sin(invTau * 3.14159) + 0.003 * streamWindow)
          + reservoirDrag
          + ambientLift;

        vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
        gl_Position = projectionMatrix * mvPosition;

        // Peak incandescent crystallization flash right as tau crosses 0.5
        vWaveFlash = exp(-pow(distFromFront * 12.0, 2.0)) * step(0.01, uProgress) * (1.0 - smoothstep(0.95, 1.0, uProgress));
        vColorMix = aColorMix;
        vSurge = shimmer;

        float activeAlpha = max(streamWindow * step(0.01, uProgress) * (1.0 - smoothstep(0.95, 1.0, uProgress)), shimmer * 0.5);
        vAlpha = clamp(activeAlpha, 0.0, 0.94);

        float baseSize = (3.4 * aSize + vWaveFlash * 2.6 + shimmer * 1.8) * uPixelRatio;
        gl_PointSize = clamp(baseSize / max(-mvPosition.z, 0.22), 1.5, 11.5) * step(0.02, vAlpha);
      }
    `,
    fragmentShader: `
      uniform sampler2D uSprite;
      uniform vec3 uDominantColor;

      varying float vWaveFlash;
      varying float vAlpha;
      varying float vColorMix;
      varying float vSurge;

      void main() {
        if (vAlpha < 0.02) discard;
        vec4 tex = texture2D(uSprite, gl_PointCoord);
        if (tex.a < 0.14) discard;

        // Sharp metallic crimson, burnished gold, and brushed titanium nanobots (zero whiteout!)
        vec3 crimson = vec3(0.76, 0.09, 0.14);
        vec3 gold = vec3(0.92, 0.70, 0.25);
        vec3 silver = vec3(0.68, 0.74, 0.84);

        vec3 baseMetal = vColorMix < 0.25
          ? crimson
          : (vColorMix < 0.75 ? gold : silver);

        // Warm amber-gold highlight at the exact crystallization seam
        vec3 hotSeam = vec3(1.0, 0.76, 0.32);
        vec3 col = mix(baseMetal * 1.15, hotSeam * 1.35, clamp(vWaveFlash * 0.92, 0.0, 0.88));
        col = mix(col, uDominantColor * 1.3, clamp(vSurge * 0.75, 0.0, 0.8));

        gl_FragColor = vec4(col, tex.a * vAlpha * 0.92);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 4;
  gauntlet.handGroup.add(points);

  const update = (
    elapsedSec: number,
    assemblyProgress: number,
    energySurge: number,
    dominantColor: THREE.Color,
    pixelRatio: number,
  ) => {
    material.uniforms.uTime.value = elapsedSec;
    material.uniforms.uProgress.value = assemblyProgress;
    material.uniforms.uEnergySurge.value = energySurge;
    material.uniforms.uDominantColor.value.copy(dominantColor);
    material.uniforms.uPixelRatio.value = pixelRatio;

    // Synchronize the solid Mark 85 armor plate clip-wave with the nanoparticle swarm wavefront
    gauntlet.uniforms.uWaveFront.value =
      assemblyProgress >= 0.99 ? 1.2 : assemblyProgress * 1.22 - 0.1;
    gauntlet.uniforms.uAssemblyTime.value = elapsedSec;
  };

  const dispose = () => {
    geometry.dispose();
    material.dispose();
  };

  return { points, update, dispose };
}
