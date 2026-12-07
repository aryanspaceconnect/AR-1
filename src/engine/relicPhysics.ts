import type { RelicKind } from '../services/decisionTypes';
import { clamp, v3, type Handedness, type HandKinematicsFrame, type Vec3 } from '../vision/handKinematics';

export type RelicHoldState = 'FREE' | 'HELD_RIGHT' | 'HELD_LEFT' | 'TRANSFERRING' | 'DISSOLVING' | 'DUSTED';

export interface SpatialRelic {
  id: number;
  kind: RelicKind;
  position: Vec3;
  velocity: Vec3;
  homePosition: Vec3;
  rotation: Vec3;
  angularSpeed: number;
  scale: number;
  state: RelicHoldState;
  /** Target hand when transferring through mid-air between hands */
  transferTarget: Handedness | null;
  transferProgress: number;
  transferStartPos: Vec3;
  transferCooldownSec: number;
  /** Blip disintegration progress [0 = intact, 1 = fully turned to ash] */
  dissolveProgress: number;
  dissolveDelay: number;
  ageSec: number;
}

export interface RelicEvent {
  type: 'spawned' | 'grabbed' | 'transferred' | 'released' | 'dusted';
  relicId: number;
  kind: RelicKind;
  hand?: Handedness;
}

const RELIC_ROTATION: RelicKind[] = [
  'arc_reactor',
  'tesseract',
  'agamotto_seal',
  'quantum_core',
  'nanotech_monolith',
];

export class RelicPhysicsEngine {
  private relics: SpatialRelic[] = [];
  private nextId = 1;

  getRelics(): readonly SpatialRelic[] {
    return this.relics;
  }

  getActiveCount(): number {
    return this.relics.filter((r) => r.state !== 'DUSTED' && r.state !== 'DISSOLVING').length;
  }

  spawnRelic(position: Vec3, preferredKind?: RelicKind): SpatialRelic {
    const kind = preferredKind ?? RELIC_ROTATION[(this.nextId - 1) % RELIC_ROTATION.length];
    const relic: SpatialRelic = {
      id: this.nextId++,
      kind,
      position: { ...position },
      velocity: { x: 0, y: 0.08, z: 0 },
      homePosition: { ...position },
      rotation: { x: 0.2, y: 0.4, z: 0 },
      angularSpeed: 1.15,
      scale: 0.01,
      state: 'FREE',
      transferTarget: null,
      transferProgress: 0,
      transferStartPos: { ...position },
      transferCooldownSec: 0,
      dissolveProgress: 0,
      dissolveDelay: 0,
      ageSec: 0,
    };

    // Keep scene crisp: cap simultaneous active relics at 6
    const active = this.relics.filter((r) => r.state !== 'DUSTED');
    if (active.length >= 6) {
      const oldestFree = active.find((r) => r.state === 'FREE');
      if (oldestFree) {
        oldestFree.state = 'DISSOLVING';
        oldestFree.dissolveDelay = 0;
      }
    }

    this.relics.push(relic);
    return relic;
  }

  /**
   * Triggers the Avengers Blip dust disintegration across active relics.
   * Severity in [0..1] controls how many relics disintegrate and the wavefront speed.
   */
  triggerBlip(snapOrigin: Vec3, severityNorm: number): number[] {
    const candidates = this.relics
      .filter((r) => r.state !== 'DISSOLVING' && r.state !== 'DUSTED')
      .sort((a, b) => v3.dist(a.position, snapOrigin) - v3.dist(b.position, snapOrigin));

    if (candidates.length === 0) return [];

    const fraction = clamp(0.45 + severityNorm * 0.55, 0.5, 1.0);
    const targetCount = Math.max(1, Math.ceil(candidates.length * fraction));
    const affectedIds: number[] = [];

    for (let i = 0; i < targetCount; i++) {
      const r = candidates[i];
      r.state = 'DISSOLVING';
      r.transferTarget = null;
      const dist = v3.dist(r.position, snapOrigin);
      r.dissolveDelay = clamp(dist * 0.45 + i * 0.14, 0.05, 1.1);
      r.dissolveProgress = 0;
      // Slight radial shockwave impulse away from snap
      const away = v3.norm(v3.sub(r.position, snapOrigin));
      r.velocity = v3.add(v3.scale(away, 0.28 + severityNorm * 0.25), { x: 0.12, y: 0.18, z: 0 });
      affectedIds.push(r.id);
    }

    return affectedIds;
  }

  /**
   * Advances spring-damper physics, magnetic grasp acquisition, two-hand handoffs,
   * and Blip dust disintegration.
   */
  step(
    dtSec: number,
    rightHand: HandKinematicsFrame | null,
    leftHand: HandKinematicsFrame | null,
  ): RelicEvent[] {
    const dt = clamp(dtSec, 1 / 240, 0.08);
    const events: RelicEvent[] = [];

    const rightGraspPoint = rightHand ? this.computeGraspTarget(rightHand) : null;
    const leftGraspPoint = leftHand ? this.computeGraspTarget(leftHand) : null;
    const rightGrasping = rightHand ? this.isHandGrasping(rightHand) : false;
    const leftGrasping = leftHand ? this.isHandGrasping(leftHand) : false;

    const rightHasRelic = this.relics.some((r) => r.state === 'HELD_RIGHT');
    const leftHasRelic = this.relics.some((r) => r.state === 'HELD_LEFT');

    for (const relic of this.relics) {
      relic.ageSec += dt;
      relic.transferCooldownSec = Math.max(0, relic.transferCooldownSec - dt);
      relic.rotation.y += dt * relic.angularSpeed;
      relic.rotation.x += dt * relic.angularSpeed * 0.35;

      if (relic.state === 'DUSTED') continue;

      if (relic.state === 'DISSOLVING') {
        if (relic.dissolveDelay > 0) {
          relic.dissolveDelay = Math.max(0, relic.dissolveDelay - dt);
        } else {
          relic.dissolveProgress = clamp(relic.dissolveProgress + dt * 0.58, 0, 1);
          relic.position = v3.add(relic.position, v3.scale(relic.velocity, dt));
          relic.velocity = v3.scale(relic.velocity, Math.exp(-1.5 * dt));
          if (relic.dissolveProgress >= 1) {
            relic.state = 'DUSTED';
            events.push({ type: 'dusted', relicId: relic.id, kind: relic.kind });
          }
        }
        continue;
      }

      // Smooth spawn scale-in
      const scaleAlpha = 1 - Math.exp(-9 * dt);
      relic.scale += (1 - relic.scale) * scaleAlpha;

      if (relic.state === 'FREE') {
        // Check magnetic grab by Right or Left hand
        const dRight = rightGraspPoint ? v3.dist(relic.position, rightGraspPoint) : Infinity;
        const dLeft = leftGraspPoint ? v3.dist(relic.position, leftGraspPoint) : Infinity;
        const graspRadius = 0.145;

        if (rightGrasping && !rightHasRelic && dRight < graspRadius && dRight <= dLeft) {
          relic.state = 'HELD_RIGHT';
          events.push({ type: 'grabbed', relicId: relic.id, kind: relic.kind, hand: 'Right' });
          continue;
        }
        if (leftGrasping && !leftHasRelic && dLeft < graspRadius) {
          relic.state = 'HELD_LEFT';
          events.push({ type: 'grabbed', relicId: relic.id, kind: relic.kind, hand: 'Left' });
          continue;
        }

        // Harmonic levitation spring around homePosition
        const bobY = Math.sin(relic.ageSec * 2.1 + relic.id) * 0.014;
        const targetPos = {
          x: relic.homePosition.x,
          y: relic.homePosition.y + bobY,
          z: relic.homePosition.z,
        };
        const springForce = v3.scale(v3.sub(targetPos, relic.position), 8.5);
        relic.velocity = v3.add(relic.velocity, v3.scale(springForce, dt));
        relic.velocity = v3.scale(relic.velocity, Math.exp(-4.2 * dt));
        relic.position = v3.add(relic.position, v3.scale(relic.velocity, dt));
      } else if (relic.state === 'HELD_RIGHT' || relic.state === 'HELD_LEFT') {
        const isRight = relic.state === 'HELD_RIGHT';
        const holder = isRight ? rightHand : leftHand;
        const holderTarget = isRight ? rightGraspPoint : leftGraspPoint;
        const holderStillGrasping = isRight ? rightGrasping : leftGrasping;
        const receiver = isRight ? leftHand : rightHand;
        const receiverTarget = isRight ? leftGraspPoint : rightGraspPoint;
        const receiverOpenOrReady = receiver !== null;

        if (!holder || !holderTarget) {
          relic.state = 'FREE';
          relic.homePosition = { ...relic.position };
          events.push({ type: 'released', relicId: relic.id, kind: relic.kind });
          continue;
        }

        // Check direct proximity handoff OR open-release toss toward other hand (respecting cooldown)
        if (relic.transferCooldownSec <= 0 && receiver && receiverTarget && receiverOpenOrReady) {
          const interHandDist = v3.dist(holderTarget, receiverTarget);
          const receiverClosing = this.isHandGrasping(receiver);
          const nearTransfer = interHandDist < 0.16 && (receiverClosing || !holderStillGrasping);
          const tossTowardReceiver =
            !holderStillGrasping &&
            interHandDist < 0.52 &&
            v3.dot(v3.norm(holder.palmVelocity), v3.norm(v3.sub(receiverTarget, holderTarget))) > 0.35;

          if (nearTransfer || tossTowardReceiver) {
            relic.state = 'TRANSFERRING';
            relic.transferTarget = isRight ? 'Left' : 'Right';
            relic.transferProgress = 0;
            relic.transferStartPos = { ...relic.position };
            events.push({
              type: 'transferred',
              relicId: relic.id,
              kind: relic.kind,
              hand: relic.transferTarget,
            });
            continue;
          }
        }

        if (!holderStillGrasping) {
          relic.state = 'FREE';
          relic.homePosition = { ...relic.position };
          relic.velocity = v3.scale(holder.palmVelocity, 0.35);
          events.push({ type: 'released', relicId: relic.id, kind: relic.kind });
          continue;
        }

        // Smooth damped tracking inside the grasping hand's palm pocket
        const followAlpha = 1 - Math.exp(-22 * dt);
        relic.position = v3.lerp(relic.position, holderTarget, followAlpha);
        relic.velocity = { ...holder.palmVelocity };
      } else if (relic.state === 'TRANSFERRING') {
        const destHand = relic.transferTarget === 'Left' ? leftHand : rightHand;
        const destTarget = relic.transferTarget === 'Left' ? leftGraspPoint : rightGraspPoint;
        if (!destHand || !destTarget) {
          relic.state = 'FREE';
          relic.transferTarget = null;
          relic.homePosition = { ...relic.position };
          continue;
        }

        relic.transferProgress = clamp(relic.transferProgress + dt * 3.2, 0, 1);
        // Parabolic Bezier-like energy arc between hands
        const t = relic.transferProgress;
        const smoothT = t * t * (3 - 2 * t);
        const linearPos = v3.lerp(relic.transferStartPos, destTarget, smoothT);
        const arcLift = Math.sin(t * Math.PI) * 0.065;
        relic.position = { x: linearPos.x, y: linearPos.y + arcLift, z: linearPos.z };

        if (relic.transferProgress >= 1) {
          relic.state = relic.transferTarget === 'Left' ? 'HELD_LEFT' : 'HELD_RIGHT';
          relic.transferTarget = null;
          relic.transferCooldownSec = 0.75;
        }
      }
    }

    // Prune fully dusted relics after a short buffer
    this.relics = this.relics.filter((r) => r.state !== 'DUSTED');
    return events;
  }

  private isHandGrasping(hand: HandKinematicsFrame): boolean {
    return hand.isPinching || hand.fingerCurlAverage > 0.48;
  }

  private computeGraspTarget(hand: HandKinematicsFrame): Vec3 {
    // Pocket slightly on the palmar side (opposite dorsal zAxis) in front of the center palm
    return v3.add(hand.palmCenter, v3.scale(hand.basis.zAxis, -0.055 * hand.worldScale));
  }
}
