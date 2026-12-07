import type { StoneId } from '../services/decisionTypes';
import { clamp, v3, type Handedness, type HandKinematicsFrame, type Vec3 } from '../vision/handKinematics';

export type StonePresenceState = 'LOCKED' | 'HELD' | 'FLOATING';

export interface StonePhysicsEntry {
  id: StoneId;
  state: StonePresenceState;
  /** World-space position when HELD or FLOATING */
  worldPosition: Vec3;
  /** Current world-space position of the gauntlet socket (updated every frame) */
  socketWorldPos: Vec3;
  /** Smooth visual scale / pop animation */
  pullTension: number;
  ageSec: number;
}

export interface StoneInteractionEvent {
  type: 'extracted' | 'placed_in_air' | 'picked_up' | 're_docked';
  stoneId: StoneId;
  position: Vec3;
}

const ALL_STONES: readonly StoneId[] = ['power', 'space', 'reality', 'soul', 'time', 'mind'];

/**
 * Depth-gated distance helper: penalizes Z mismatch more cleanly than raw spherical distance
 * so grabbing in front of or behind a socket is accurate.
 */
function depthAwareDistance(a: Vec3, b: Vec3): { lateral: number; depthDiff: number; score: number } {
  const lateral = Math.hypot(a.x - b.x, a.y - b.y);
  const depthDiff = Math.abs(a.z - b.z);
  const score = Math.hypot(lateral, depthDiff * 1.15);
  return { lateral, depthDiff, score };
}

/**
 * Pure state & physics engine for accurately pulling Infinity Stones out of the Mark 85 Gauntlet,
 * picking up stones/relics from the palm center or two-finger pinch, placing them suspended in mid-air,
 * and re-docking them cleanly without chain-grabbing neighboring stones.
 */
export class StoneInteractionEngine {
  private readonly stones = new Map<StoneId, StonePhysicsEntry>();
  private heldStoneId: StoneId | null = null;
  private hoveredStoneId: StoneId | null = null;
  private reDockCooldownSec = 0;
  private extractCooldownSec = 0;
  /** After placing or re-docking a stone, user must open their pinch before grabbing another stone! */
  private requirePinchRelease = false;

  constructor() {
    for (const id of ALL_STONES) {
      this.stones.set(id, {
        id,
        state: 'LOCKED',
        worldPosition: { x: 0, y: 0, z: -0.45 },
        socketWorldPos: { x: 0, y: 0, z: -0.45 },
        pullTension: 0,
        ageSec: 0,
      });
    }
  }

  getStone(id: StoneId): StonePhysicsEntry {
    return this.stones.get(id)!;
  }

  getAllStones(): StonePhysicsEntry[] {
    return ALL_STONES.map((id) => this.stones.get(id)!);
  }

  getLockedCount(): number {
    let count = 0;
    for (const s of this.stones.values()) {
      if (s.state === 'LOCKED') count++;
    }
    return count;
  }

  getHeldStoneId(): StoneId | null {
    return this.heldStoneId;
  }

  getHoveredStoneId(): StoneId | null {
    return this.hoveredStoneId;
  }

  /** Direct programmatic extraction for deterministic testing or quick interaction */
  extractStoneToAir(stoneId: StoneId, airPos: Vec3): void {
    const entry = this.stones.get(stoneId);
    if (!entry) return;
    if (this.heldStoneId === stoneId) this.heldStoneId = null;
    entry.state = 'FLOATING';
    entry.worldPosition = { ...airPos };
    entry.pullTension = 0;
  }

  resetAllLocked(): void {
    this.heldStoneId = null;
    this.hoveredStoneId = null;
    this.reDockCooldownSec = 0;
    this.extractCooldownSec = 0;
    this.requirePinchRelease = false;
    for (const s of this.stones.values()) {
      s.state = 'LOCKED';
      s.pullTension = 0;
    }
  }

  /**
   * Advances stone extraction, mid-air levitation, and socket re-docking.
   */
  step(
    dtSec: number,
    socketPositions: Record<StoneId, Vec3>,
    extractorHand: HandKinematicsFrame | null,
    gauntletReady: boolean,
  ): StoneInteractionEvent[] {
    const dt = clamp(dtSec, 1 / 240, 0.1);
    const events: StoneInteractionEvent[] = [];
    this.reDockCooldownSec = Math.max(0, this.reDockCooldownSec - dt);
    this.extractCooldownSec = Math.max(0, this.extractCooldownSec - dt);

    for (const id of ALL_STONES) {
      const s = this.stones.get(id)!;
      s.ageSec += dt;
      s.socketWorldPos = { ...socketPositions[id] };
      if (s.state === 'LOCKED') {
        s.worldPosition = { ...s.socketWorldPos };
      }
    }

    // Active pinch point: Thumb(#4)+Index(#8) or Thumb(#4)+Middle(#12)
    const indexPinch = extractorHand
      ? v3.lerp(extractorHand.worldPoints[4], extractorHand.worldPoints[8], 0.5)
      : null;
    const middlePinch = extractorHand
      ? v3.lerp(extractorHand.worldPoints[4], extractorHand.worldPoints[12], 0.5)
      : null;

    const pinchPoint = extractorHand ? extractorHand.pinchPoint : null;
    const isTwoFingerPinch = extractorHand
      ? extractorHand.pinchApertureNorm < 0.39 || extractorHand.snapApertureNorm < 0.39
      : false;
    const isPalmCupGrasp = extractorHand ? extractorHand.fingerCurlAverage > 0.62 : false;
    const isGrabbing = isTwoFingerPinch || isPalmCupGrasp;

    if (!isGrabbing) {
      this.requirePinchRelease = false;
    }

    // Compute accurate hover target (only when not currently holding a stone)
    this.hoveredStoneId = null;
    if (!this.heldStoneId && extractorHand && pinchPoint) {
      let bestHover: StoneId | null = null;
      let bestScore = Infinity;
      for (const id of ALL_STONES) {
        const s = this.stones.get(id)!;
        const target = s.state === 'FLOATING' ? s.worldPosition : s.socketWorldPos;
        if (s.state === 'LOCKED' && !gauntletReady) continue;
        const d = depthAwareDistance(pinchPoint, target);
        if (d.lateral < 0.06 && d.depthDiff < 0.085 && d.score < bestScore) {
          bestScore = d.score;
          bestHover = id;
        }
      }
      this.hoveredStoneId = bestHover;
    }

    if (this.heldStoneId) {
      const held = this.stones.get(this.heldStoneId)!;
      const anchorPt =
        isPalmCupGrasp && !isTwoFingerPinch && extractorHand
          ? v3.lerp(extractorHand.palmCenter, pinchPoint ?? extractorHand.palmCenter, 0.45)
          : pinchPoint;

      if (!extractorHand || !anchorPt || !isGrabbing) {
        // Release: re-dock ONLY if brought accurately over its socket, otherwise leave floating in air!
        const dSock = depthAwareDistance(held.worldPosition, held.socketWorldPos);
        if (gauntletReady && dSock.lateral < 0.048 && dSock.depthDiff < 0.075 && this.reDockCooldownSec <= 0) {
          held.state = 'LOCKED';
          held.worldPosition = { ...held.socketWorldPos };
          held.pullTension = 0;
          this.extractCooldownSec = 0.48;
          this.requirePinchRelease = true;
          events.push({ type: 're_docked', stoneId: held.id, position: { ...held.socketWorldPos } });
        } else {
          held.state = 'FLOATING';
          held.pullTension = 0;
          this.extractCooldownSec = 0.3;
          events.push({ type: 'placed_in_air', stoneId: held.id, position: { ...held.worldPosition } });
        }
        this.heldStoneId = null;
      } else {
        // Smooth follow inside extractor fingers
        const followAlpha = 1 - Math.exp(-28 * dt);
        held.worldPosition = v3.lerp(held.worldPosition, anchorPt, followAlpha);
        const distToSocket = v3.dist(held.worldPosition, held.socketWorldPos);
        held.pullTension = clamp(distToSocket / 0.12, 0, 1);

        // Snap-lock back into socket when returned directly over its empty socket
        const dSock = depthAwareDistance(held.worldPosition, held.socketWorldPos);
        if (gauntletReady && dSock.lateral < 0.028 && dSock.depthDiff < 0.06 && this.reDockCooldownSec <= 0) {
          held.state = 'LOCKED';
          held.worldPosition = { ...held.socketWorldPos };
          held.pullTension = 0;
          this.heldStoneId = null;
          this.reDockCooldownSec = 0.6;
          this.extractCooldownSec = 0.55;
          // CRITICAL: prevent immediately pulling a neighboring stone while pinch is still closed!
          this.requirePinchRelease = true;
          events.push({ type: 're_docked', stoneId: held.id, position: { ...held.socketWorldPos } });
        }
      }
    } else if (
      extractorHand &&
      pinchPoint &&
      isGrabbing &&
      !this.requirePinchRelease
    ) {
      // Candidate pick anchors: active pinch, secondary finger pinch, AND palm center (for palm-center picks!)
      const pickAnchors: Vec3[] = [pinchPoint];
      if (indexPinch) pickAnchors.push(indexPinch);
      if (middlePinch) pickAnchors.push(middlePinch);
      if (isPalmCupGrasp) pickAnchors.push(extractorHand.palmCenter);

      let bestStone: StonePhysicsEntry | null = null;
      let bestScore = Infinity;

      // Priority 1: Pick up an already FLOATING stone in mid-air
      for (const id of ALL_STONES) {
        const s = this.stones.get(id)!;
        if (s.state !== 'FLOATING') continue;
        for (const anchor of pickAnchors) {
          const d = depthAwareDistance(anchor, s.worldPosition);
          if (d.lateral < 0.065 && d.depthDiff < 0.09 && d.score < bestScore) {
            bestScore = d.score;
            bestStone = s;
          }
        }
      }

      // Priority 2: Extract a LOCKED stone directly from its gauntlet socket (strict lateral/depth gate + cooldown)
      if (!bestStone && gauntletReady && this.extractCooldownSec <= 0) {
        for (const id of ALL_STONES) {
          const s = this.stones.get(id)!;
          if (s.state !== 'LOCKED') continue;
          const activePinch =
            extractorHand.pinchApertureNorm <= extractorHand.snapApertureNorm
              ? indexPinch ?? pinchPoint
              : middlePinch ?? pinchPoint;
          const d = depthAwareDistance(activePinch, s.socketWorldPos);
          if (d.lateral < 0.052 && d.depthDiff < 0.08 && d.score < bestScore) {
            bestScore = d.score;
            bestStone = s;
          }
        }
      }

      if (bestStone) {
        const wasLocked = bestStone.state === 'LOCKED';
        bestStone.state = 'HELD';
        bestStone.worldPosition = v3.lerp(bestStone.worldPosition, pinchPoint, 0.55);
        this.heldStoneId = bestStone.id;
        this.reDockCooldownSec = wasLocked ? 0.65 : 0.3;
        events.push({
          type: wasLocked ? 'extracted' : 'picked_up',
          stoneId: bestStone.id,
          position: { ...bestStone.worldPosition },
        });
      }
    }

    return events;
  }
}

/**
 * Pure handedness-role selector:
 * Whichever hand first establishes the Mark 85 Gauntlet keeps the gauntlet while tracked,
 * and the opposite hand acts as the interactive extractor & real-time depth occluder.
 */
export function resolveHandRoles(
  currentGauntletSide: Handedness | null,
  hasRight: boolean,
  hasLeft: boolean,
  rightMissingMs: number,
  leftMissingMs: number,
): { gauntletSide: Handedness | null; extractorSide: Handedness | null } {
  if (currentGauntletSide === 'Left') {
    if (hasLeft || leftMissingMs < 700) {
      return { gauntletSide: 'Left', extractorSide: hasRight ? 'Right' : null };
    }
  } else if (currentGauntletSide === 'Right') {
    if (hasRight || rightMissingMs < 700) {
      return { gauntletSide: 'Right', extractorSide: hasLeft ? 'Left' : null };
    }
  }

  if (hasRight && !hasLeft) return { gauntletSide: 'Right', extractorSide: null };
  if (hasLeft && !hasRight) return { gauntletSide: 'Left', extractorSide: null };
  if (hasRight && hasLeft) return { gauntletSide: 'Right', extractorSide: 'Left' };
  return { gauntletSide: null, extractorSide: null };
}
