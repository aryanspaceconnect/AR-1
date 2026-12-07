export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Handedness = 'Right' | 'Left';

export interface HandBasis {
  /** Radial axis (pinky -> index/thumb side) */
  xAxis: Vec3;
  /** Distal axis (wrist -> middle MCP) */
  yAxis: Vec3;
  /** Dorsal surface normal (pointing out from back of hand, where Infinity Stones sit) */
  zAxis: Vec3;
  /** 3x3 column-major orthonormal rotation matrix */
  matrix3: [number, number, number, number, number, number, number, number, number];
  /** Determinant (must be ~ +1.0 for proper SO(3) rotation) */
  determinant: number;
}

export interface FingerJointAngles {
  /** Flexion at MCP (knuckle) in radians [0, 1.65] */
  mcpFlex: number;
  /** Lateral splay / abduction at MCP in radians [-0.45, 0.45] */
  mcpAbduct: number;
  /** Flexion at PIP (middle joint) in radians [0, 1.85] */
  pipFlex: number;
  /** Flexion at DIP (tip joint) in radians [0, 1.35] */
  dipFlex: number;
  /** Overall normalized curl [0 = fully extended, 1 = fully clenched] */
  curl: number;
}

export interface TwoBoneIKResult {
  midJoint: Vec3;
  endJoint: Vec3;
  shoulderAngle: number;
  elbowAngle: number;
  reachable: boolean;
}

/**
 * Dense 35-point biomechanical hand manifold derived from 21 tracked landmarks +
 * anatomical metacarpal ridges, wrist condyles, and palmar pads.
 */
export interface DenseHandManifold {
  /** Radial & ulnar wrist condyles */
  wristRadial: Vec3;
  wristUlnar: Vec3;
  /** Dorsal metacarpal arch centers leading to Index, Middle, Ring, Pinky MCPs */
  metacarpalMids: [Vec3, Vec3, Vec3, Vec3];
  /** Midpoints along proximal & intermediate phalanges for dorsal plating curvature */
  phalanxMidpoints: Vec3[];
  /** Thenar (thumb muscle) and hypothenar pads */
  thenarCenter: Vec3;
  hypothenarCenter: Vec3;
}

export interface HandKinematicsFrame {
  handedness: Handedness;
  timestampMs: number;
  /** 21 3D points in camera-aligned world units (Right-handed, +X right, +Y up, -Z forward) */
  worldPoints: Vec3[];
  /** 21 normalized screen points [0..1] for depth overlap / target raycasting */
  normPoints: Vec3[];
  /** Dense biomechanical sub-joint manifold */
  denseManifold: DenseHandManifold;
  /** Which fingers [thumb, index, middle, ring, pinky] are currently biomechanically predicted due to occlusion */
  predictedFingers: [boolean, boolean, boolean, boolean, boolean];
  /** Orthonormal basis anchored at dorsal hand center */
  basis: HandBasis;
  /** Decoupled forearm basis (heavily damped + IK elbow alignment so wrist bending doesn't swing forearm) */
  forearmBasis: HandBasis;
  /** Anchor centers in world space */
  wristPos: Vec3;
  palmCenter: Vec3;
  dorsalCenter: Vec3;
  /** Pinhole-estimated metric distance from camera lens in centimeters */
  depthCm: number;
  /** Metric palm length (wrist 0 -> middle MCP 9) in cm */
  palmLengthCm: number;
  /** Metric palm width (index MCP 5 -> pinky MCP 17) in cm */
  palmWidthCm: number;
  /** Aspect ratio L/W */
  handAspectRatio: number;
  /** Scale factor converting unit hand model to real world units at current depth */
  worldScale: number;
  /** 5x5 normalized pairwise fingertip distances [thumb, index, middle, ring, pinky] */
  fingertipDistanceMatrix: number[][];
  /** Thumb tip (4) to Index tip (8) normalized by palm length */
  pinchApertureNorm: number;
  /** Thumb tip (4) to Middle tip (12) normalized by palm length */
  snapApertureNorm: number;
  /** Index tip (8) to Wrist (0) normalized by palm length */
  indexToWristNorm: number;
  /** Middle tip (12) to Wrist (0) normalized by palm length */
  middleToWristNorm: number;
  /** Pinch world midpoint (Thumb + Index or Thumb + Middle whichever is closer) */
  pinchPoint: Vec3;
  /** Screen-normalized aiming point (Index tip #8) */
  indexAimNorm: Vec3;
  /** Per-finger articulated joint angles [thumb, index, middle, ring, pinky] */
  fingers: [
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
  ];
  /** Mean curl across index..pinky [0..1] */
  fingerCurlAverage: number;
  /** Dot product of dorsal normal with +Z camera axis (+1 = back of hand facing camera, -1 = palm facing camera) */
  dorsalFacingCamera: number;
  /** Linear speed of palm center in cm/s */
  handSpeedCms: number;
  /** Velocity vector of palm center in world units/s */
  palmVelocity: Vec3;
  /** Gesture flags derived from exact geometry */
  isPinching: boolean;
  isOpenPalm: boolean;
  isFist: boolean;
}

export type SnapPhase = 'IDLE' | 'COCKED' | 'SNAPPED';
export type SnapFingerType = 'index' | 'middle';

export interface SnapTelemetry {
  phase: SnapPhase;
  triggered: boolean;
  /** Which finger executed the snap ('index' = first finger, 'middle' = second finger) */
  snappedFinger: SnapFingerType | null;
  /** Tension buildup [0..1] while thumb & index/middle finger press together */
  charge: number;
  /** Positive rate of thumb-finger separation in palmLengths/sec */
  snapSeparationVelocity: number;
  /** Positive rate of striking fingertip dropping toward wrist/palm in palmLengths/sec */
  middleToPalmDropRate: number;
  /** World-space origin of the snap impulse */
  snapOrigin: Vec3;
}

export const v3 = {
  create(x = 0, y = 0, z = 0): Vec3 {
    return { x, y, z };
  },
  add(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
  },
  sub(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
  },
  scale(a: Vec3, s: number): Vec3 {
    return { x: a.x * s, y: a.y * s, z: a.z * s };
  },
  dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  },
  cross(a: Vec3, b: Vec3): Vec3 {
    return {
      x: a.y * b.z - a.z * b.y,
      y: a.z * b.x - a.x * b.z,
      z: a.x * b.y - a.y * b.x,
    };
  },
  lenSq(a: Vec3): number {
    return a.x * a.x + a.y * a.y + a.z * a.z;
  },
  len(a: Vec3): number {
    return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
  },
  dist(a: Vec3, b: Vec3): number {
    return v3.len(v3.sub(a, b));
  },
  norm(a: Vec3): Vec3 {
    const l = v3.len(a);
    if (l < 1e-8) return { x: 0, y: 1, z: 0 };
    return { x: a.x / l, y: a.y / l, z: a.z / l };
  },
  lerp(a: Vec3, b: Vec3, t: number): Vec3 {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
    };
  },
};

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function rotateAroundAxis(vec: Vec3, axis: Vec3, angleRad: number): Vec3 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const k = v3.norm(axis);
  const kDotV = v3.dot(k, vec);
  const kCrossV = v3.cross(k, vec);
  return {
    x: vec.x * c + kCrossV.x * s + k.x * kDotV * (1 - c),
    y: vec.y * c + kCrossV.y * s + k.y * kDotV * (1 - c),
    z: vec.z * c + kCrossV.z * s + k.z * kDotV * (1 - c),
  };
}

/**
 * One-Euro adaptive low-pass filter (Casiez et al., CHI 2012).
 */
export class OneEuroFilter1D {
  private prevX: number | null = null;
  private prevDx = 0;
  private prevTimeMs = 0;

  constructor(
    private readonly minCutoff = 1.6,
    private readonly beta = 0.04,
    private readonly dCutoff = 1.0,
  ) {}

  private alpha(cutoff: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(dtSec, 1e-4));
  }

  filter(x: number, timestampMs: number): number {
    if (this.prevX === null) {
      this.prevX = x;
      this.prevDx = 0;
      this.prevTimeMs = timestampMs;
      return x;
    }
    const dtSec = Math.max((timestampMs - this.prevTimeMs) / 1000, 1 / 240);
    this.prevTimeMs = timestampMs;

    const dx = (x - this.prevX) / dtSec;
    const ad = this.alpha(this.dCutoff, dtSec);
    const edx = ad * dx + (1 - ad) * this.prevDx;
    this.prevDx = edx;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, dtSec);
    const filtered = a * x + (1 - a) * this.prevX;
    this.prevX = filtered;
    return filtered;
  }

  reset(): void {
    this.prevX = null;
    this.prevDx = 0;
  }
}

export class OneEuroFilter3D {
  private readonly fx: OneEuroFilter1D;
  private readonly fy: OneEuroFilter1D;
  private readonly fz: OneEuroFilter1D;

  constructor(minCutoff = 1.6, beta = 0.65, dCutoff = 1.0) {
    this.fx = new OneEuroFilter1D(minCutoff, beta, dCutoff);
    this.fy = new OneEuroFilter1D(minCutoff, beta, dCutoff);
    this.fz = new OneEuroFilter1D(minCutoff, beta, dCutoff);
  }

  filter(p: Vec3, timestampMs: number): Vec3 {
    return {
      x: this.fx.filter(p.x, timestampMs),
      y: this.fy.filter(p.y, timestampMs),
      z: this.fz.filter(p.z, timestampMs),
    };
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}

/**
 * Analytical 2-Bone Inverse Kinematics solver via Law of Cosines.
 */
export function solveTwoBoneIK(
  root: Vec3,
  target: Vec3,
  len1: number,
  len2: number,
  poleHint: Vec3,
): TwoBoneIKResult {
  const toTarget = v3.sub(target, root);
  const rawDist = v3.len(toTarget);
  const minDist = Math.abs(len1 - len2) + 1e-4;
  const maxDist = len1 + len2 - 1e-4;
  const reachable = rawDist >= minDist && rawDist <= maxDist;
  const dist = clamp(rawDist, minDist, maxDist);

  const dir = rawDist > 1e-6 ? v3.scale(toTarget, 1 / rawDist) : { x: 0, y: 1, z: 0 };

  const cosAlpha = clamp((len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist), -1, 1);
  const cosBeta = clamp((len1 * len1 + len2 * len2 - dist * dist) / (2 * len1 * len2), -1, 1);
  const shoulderAngle = Math.acos(cosAlpha);
  const elbowAngle = Math.PI - Math.acos(cosBeta);

  const toPole = v3.sub(poleHint, root);
  const proj = v3.scale(dir, v3.dot(toPole, dir));
  let bendAxis = v3.sub(toPole, proj);
  if (v3.lenSq(bendAxis) < 1e-8) {
    const fallback = Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    bendAxis = v3.cross(dir, fallback);
  }
  const bendDir = v3.norm(bendAxis);

  const midJoint = v3.add(
    root,
    v3.add(
      v3.scale(dir, len1 * Math.cos(shoulderAngle)),
      v3.scale(bendDir, len1 * Math.sin(shoulderAngle)),
    ),
  );
  const endJoint = v3.add(root, v3.scale(dir, dist));

  return {
    midJoint,
    endJoint,
    shoulderAngle,
    elbowAngle,
    reachable,
  };
}

/**
 * Computes an exact right-handed SO(3) orthonormal basis for the hand.
 * +Y = Wrist(0) -> Middle MCP(9)
 * +Z = Dorsal outward normal (back of hand, where Infinity Stones mount)
 * +X = Radial axis
 */
export function computeHandBasis(points: Vec3[], handedness: Handedness): HandBasis {
  const wrist = points[0];
  const indexMcp = points[5];
  const middleMcp = points[9];
  const pinkyMcp = points[17];

  const yAxis = v3.norm(v3.sub(middleMcp, wrist));
  const pinkyToIndex = v3.sub(indexMcp, pinkyMcp);

  const rawZ =
    handedness === 'Right'
      ? v3.cross(yAxis, pinkyToIndex)
      : v3.cross(pinkyToIndex, yAxis);

  const zAxis = v3.norm(rawZ);
  const xAxis = v3.norm(v3.cross(yAxis, zAxis));

  const det =
    xAxis.x * (yAxis.y * zAxis.z - yAxis.z * zAxis.y) -
    yAxis.x * (xAxis.y * zAxis.z - xAxis.z * zAxis.y) +
    zAxis.x * (xAxis.y * yAxis.z - xAxis.z * yAxis.y);

  return {
    xAxis,
    yAxis,
    zAxis,
    matrix3: [
      xAxis.x, xAxis.y, xAxis.z,
      yAxis.x, yAxis.y, yAxis.z,
      zAxis.x, zAxis.y, zAxis.z,
    ],
    determinant: det,
  };
}

/**
 * Computes a decoupled forearm SO(3) basis via angularly-damped wrist tracking clamped to ±27°
 * so flexing/extending the wrist articulates cleanly at the wrist gimbal without detaching on horizontal arms.
 */
function computeDecoupledForearmBasis(
  _points: Vec3[],
  palmBasis: HandBasis,
  prevForearmBasis: HandBasis | null,
  dtSec: number,
): HandBasis {
  if (!prevForearmBasis) {
    return {
      xAxis: { ...palmBasis.xAxis },
      yAxis: { ...palmBasis.yAxis },
      zAxis: { ...palmBasis.zAxis },
      matrix3: [...palmBasis.matrix3],
      determinant: palmBasis.determinant,
    };
  }

  // Smoothly damp forearm following fast wrist bends while clamping max deviation to anatomical ~0.48 rad
  const followAlpha = 1 - Math.exp(-4.2 * clamp(dtSec, 1 / 120, 0.08));
  let yAxis = v3.norm(v3.lerp(prevForearmBasis.yAxis, palmBasis.yAxis, followAlpha));

  const cosAngle = clamp(v3.dot(yAxis, palmBasis.yAxis), -1, 1);
  const angle = Math.acos(cosAngle);
  const maxWristBendRad = 0.48;
  if (angle > maxWristBendRad) {
    // Pull yAxis back cleanly onto the maxWristBendRad cone around palmBasis.yAxis
    const tClamp = 1 - maxWristBendRad / Math.max(angle, 1e-4);
    yAxis = v3.norm(v3.lerp(yAxis, palmBasis.yAxis, tClamp));
  }

  const zRaw = v3.lerp(prevForearmBasis.zAxis, palmBasis.zAxis, followAlpha * 1.4);
  const zAxis = v3.norm(v3.sub(zRaw, v3.scale(yAxis, v3.dot(zRaw, yAxis))));
  const xAxis = v3.norm(v3.cross(yAxis, zAxis));

  const det =
    xAxis.x * (yAxis.y * zAxis.z - yAxis.z * zAxis.y) -
    yAxis.x * (xAxis.y * zAxis.z - xAxis.z * zAxis.y) +
    zAxis.x * (xAxis.y * yAxis.z - xAxis.z * yAxis.y);

  return {
    xAxis,
    yAxis,
    zAxis,
    matrix3: [
      xAxis.x, xAxis.y, xAxis.z,
      yAxis.x, yAxis.y, yAxis.z,
      zAxis.x, zAxis.y, zAxis.z,
    ],
    determinant: det,
  };
}

/**
 * Estimates metric depth from camera lens in centimeters using calibrated pinhole geometry.
 */
export function computePinholeDepthCm(
  normLandmarks: Vec3[],
  worldLandmarks: Vec3[],
  viewportWidth: number,
  viewportHeight: number,
  verticalFovDeg = 50,
  calibratedPalmLenCm?: number,
  calibratedPalmWidCm?: number,
): { depthCm: number; palmLengthCm: number; palmWidthCm: number } {
  const fovRad = (verticalFovDeg * Math.PI) / 180;
  const focalPx = viewportHeight / (2 * Math.tan(fovRad / 2));

  const rawPalmLenCm = v3.dist(worldLandmarks[0], worldLandmarks[9]) * 100;
  const rawPalmWidCm = v3.dist(worldLandmarks[5], worldLandmarks[17]) * 100;

  const instPalmLen = clamp(rawPalmLenCm > 2 ? rawPalmLenCm : 9.4, 6.2, 13.5);
  const instPalmWid = clamp(rawPalmWidCm > 2 ? rawPalmWidCm : 8.0, 5.2, 11.8);

  const palmLengthCm = calibratedPalmLenCm
    ? calibratedPalmLenCm * 0.85 + instPalmLen * 0.15
    : instPalmLen;
  const palmWidthCm = calibratedPalmWidCm
    ? calibratedPalmWidCm * 0.85 + instPalmWid * 0.15
    : instPalmWid;

  const dxLen = (normLandmarks[9].x - normLandmarks[0].x) * viewportWidth;
  const dyLen = (normLandmarks[9].y - normLandmarks[0].y) * viewportHeight;
  const pxLen = Math.hypot(dxLen, dyLen);

  const dxWid = (normLandmarks[5].x - normLandmarks[17].x) * viewportWidth;
  const dyWid = (normLandmarks[5].y - normLandmarks[17].y) * viewportHeight;
  const pxWid = Math.hypot(dxWid, dyWid);

  const zFromLen = pxLen > 8 ? (focalPx * palmLengthCm) / pxLen : 90;
  const zFromWid = pxWid > 8 ? (focalPx * palmWidthCm) / pxWid : 90;

  const wLen = pxLen * pxLen;
  const wWid = pxWid * pxWid;
  const zWeighted = (zFromLen * wLen + zFromWid * wWid) / Math.max(wLen + wWid, 1e-4);
  const depthCm = clamp(0.65 * Math.min(zFromLen, zFromWid) + 0.35 * zWeighted, 16, 165);

  return { depthCm, palmLengthCm, palmWidthCm };
}

function jointFlexAngle(pPrev: Vec3, pJoint: Vec3, pNext: Vec3): number {
  const b1 = v3.norm(v3.sub(pJoint, pPrev));
  const b2 = v3.norm(v3.sub(pNext, pJoint));
  const c = clamp(v3.dot(b1, b2), -1, 1);
  return Math.acos(c);
}

export const FINGER_CHAINS: ReadonlyArray<[number, number, number, number]> = [
  [1, 2, 3, 4],     // Thumb: CMC -> MCP -> IP -> Tip
  [5, 6, 7, 8],     // Index: MCP -> PIP -> DIP -> Tip
  [9, 10, 11, 12],  // Middle
  [13, 14, 15, 16], // Ring
  [17, 18, 19, 20], // Pinky
];

const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const;

export function computeFingerAngles(
  points: Vec3[],
  basis: HandBasis,
): [
  FingerJointAngles,
  FingerJointAngles,
  FingerJointAngles,
  FingerJointAngles,
  FingerJointAngles,
] {
  const wrist = points[0];
  const results = FINGER_CHAINS.map(([j0, j1, j2, j3], fingerIdx): FingerJointAngles => {
    const mcpFlexRaw = jointFlexAngle(wrist, points[j0], points[j1]);
    const pipFlexRaw = jointFlexAngle(points[j0], points[j1], points[j2]);
    const dipFlexRaw = jointFlexAngle(points[j1], points[j2], points[j3]);

    const proxDir = v3.norm(v3.sub(points[j1], points[j0]));
    const lateralComp = v3.dot(proxDir, basis.xAxis);
    const distalComp = Math.max(0.15, v3.dot(proxDir, basis.yAxis));
    const mcpAbduct = clamp(Math.atan2(lateralComp, distalComp), -0.5, 0.5);

    const mcpFlex = clamp(fingerIdx === 0 ? mcpFlexRaw * 0.85 : mcpFlexRaw, 0, 1.65);
    const pipFlex = clamp(pipFlexRaw, 0, 1.85);
    const dipFlex = clamp(dipFlexRaw, 0, 1.35);

    const curl = clamp((mcpFlex + pipFlex + dipFlex * 0.8) / 3.4, 0, 1);

    return { mcpFlex, mcpAbduct, pipFlex, dipFlex, curl };
  });

  return results as [
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
    FingerJointAngles,
  ];
}

export function computeFingertipDistanceMatrix(points: Vec3[], palmLength: number): number[][] {
  const invPalm = 1 / Math.max(palmLength, 1e-4);
  const matrix: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const row: number[] = [];
    const pi = points[FINGERTIP_INDICES[i]];
    for (let j = 0; j < 5; j++) {
      if (i === j) {
        row.push(0);
      } else {
        row.push(v3.dist(pi, points[FINGERTIP_INDICES[j]]) * invPalm);
      }
    }
    matrix.push(row);
  }
  return matrix;
}

/**
 * Biomechanical Kinematic Occlusion Predictor:
 * Calibrates each finger's resting bone lengths and predicts anatomically seated joints
 * when a finger is occluded behind the palm, foreshortened, or suffering tracking dropouts.
 */
export class HandKinematicPredictor {
  private restSegmentLens: number[][] = [
    [0.031, 0.029, 0.025], // Thumb
    [0.039, 0.025, 0.021], // Index
    [0.044, 0.028, 0.022], // Middle
    [0.040, 0.026, 0.021], // Ring
    [0.032, 0.021, 0.018], // Pinky
  ];
  private prevWorldPoints: Vec3[] | null = null;
  private prevAngles: FingerJointAngles[] | null = null;
  private angleVelocities: Array<{ mcp: number; pip: number; dip: number }> = Array.from(
    { length: 5 },
    () => ({ mcp: 0, pip: 0, dip: 0 }),
  );
  private prevTimestampMs = 0;
  private calibratedPalmLenCm: number | undefined;
  private calibratedPalmWidCm: number | undefined;

  getCalibratedPalm(): { palmLenCm?: number; palmWidCm?: number } {
    return { palmLenCm: this.calibratedPalmLenCm, palmWidCm: this.calibratedPalmWidCm };
  }

  updateCalibration(palmLenCm: number, palmWidCm: number, dorsalFacing: number): void {
    // Update physical baseline most strongly when hand faces camera cleanly without foreshortening
    const weight = Math.abs(dorsalFacing) > 0.55 ? 0.08 : 0.02;
    this.calibratedPalmLenCm =
      this.calibratedPalmLenCm === undefined
        ? palmLenCm
        : this.calibratedPalmLenCm * (1 - weight) + palmLenCm * weight;
    this.calibratedPalmWidCm =
      this.calibratedPalmWidCm === undefined
        ? palmWidCm
        : this.calibratedPalmWidCm * (1 - weight) + palmWidCm * weight;
  }

  reset(): void {
    this.prevWorldPoints = null;
    this.prevAngles = null;
    this.prevTimestampMs = 0;
  }

  stabilizeAndPredict(
    worldPoints: Vec3[],
    basis: HandBasis,
    timestampMs: number,
  ): {
    points: Vec3[];
    predictedFingers: [boolean, boolean, boolean, boolean, boolean];
  } {
    const out = worldPoints.map((p) => ({ ...p }));
    const predicted: [boolean, boolean, boolean, boolean, boolean] = [
      false,
      false,
      false,
      false,
      false,
    ];

    const dtSec =
      this.prevTimestampMs > 0 ? clamp((timestampMs - this.prevTimestampMs) / 1000, 1 / 120, 0.12) : 1 / 60;

    const currentAngles = computeFingerAngles(out, basis);
    const palmLen = Math.max(v3.dist(out[0], out[9]), 0.045);

    // Assess plausibility per finger; learn resting lengths on clean frames, predict on occluded frames
    const rawSegmentLengths: number[][] = [];
    for (let f = 0; f < 5; f++) {
      const chain = FINGER_CHAINS[f];
      const lens = [
        v3.dist(out[chain[0]], out[chain[1]]),
        v3.dist(out[chain[1]], out[chain[2]]),
        v3.dist(out[chain[2]], out[chain[3]]),
      ];
      rawSegmentLengths.push(lens);

      const rest = this.restSegmentLens[f];
      let implausible = false;

      for (let s = 0; s < 3; s++) {
        if (lens[s] < rest[s] * 0.48 || lens[s] > rest[s] * 1.72) {
          implausible = true;
          break;
        }
      }

      // Check sudden velocity jump at tip when occluded behind palm
      if (!implausible && this.prevWorldPoints) {
        const tipIdx = chain[3];
        const tipSpeed = v3.dist(out[tipIdx], this.prevWorldPoints[tipIdx]) / dtSec;
        if (tipSpeed > 3.6 && lens[0] < rest[0] * 0.72) {
          implausible = true;
        }
      }

      if (!implausible) {
        // Calibrate true anatomical bone lengths gradually
        for (let s = 0; s < 3; s++) {
          rest[s] = rest[s] * 0.92 + clamp(lens[s], 0.012, 0.065) * 0.08;
        }
        if (this.prevAngles) {
          const pa = this.prevAngles[f];
          const ca = currentAngles[f];
          this.angleVelocities[f] = {
            mcp: clamp((ca.mcpFlex - pa.mcpFlex) / dtSec, -8, 8),
            pip: clamp((ca.pipFlex - pa.pipFlex) / dtSec, -8, 8),
            dip: clamp((ca.dipFlex - pa.dipFlex) / dtSec, -8, 8),
          };
        }
      } else if (this.prevAngles) {
        // Reconstruct occluded finger using damped angular prediction + sympathetic neighbor coupling + forward kinematics!
        predicted[f] = true;
        const pa = this.prevAngles[f];
        const vel = this.angleVelocities[f];
        const damp = Math.exp(-7.5 * dtSec);

        // Sympathetic coupling to nearest healthy finger (for fingers 1..4)
        let neighborCurl = pa.curl;
        if (f >= 1) {
          const adjIdx = f > 1 ? f - 1 : f + 1;
          neighborCurl = currentAngles[adjIdx].curl;
        }

        const predMcp = clamp(
          (pa.mcpFlex + vel.mcp * dtSec * damp) * 0.78 + neighborCurl * 1.15 * 0.22,
          0.08,
          1.55,
        );
        const predPip = clamp(
          (pa.pipFlex + vel.pip * dtSec * damp) * 0.78 + neighborCurl * 1.35 * 0.22,
          0.08,
          1.72,
        );
        const predDip = clamp(
          (pa.dipFlex + vel.dip * dtSec * damp) * 0.78 + neighborCurl * 0.95 * 0.22,
          0.05,
          1.25,
        );

        // Forward kinematics seated cleanly from MCP joint (chain[0]) along hand palmar bend plane
        const mcpPos = out[chain[0]];
        const abduct = pa.mcpAbduct;
        // Neutral base ray rotated slightly by abduction
        const baseRay = v3.norm(
          rotateAroundAxis(basis.yAxis, basis.zAxis, f === 0 ? abduct * 1.1 : -abduct * 0.5),
        );
        // Flexion axis tilts toward palm (-zAxis) around lateral xAxis
        const flexAxis = basis.xAxis;
        const dir1 = v3.norm(rotateAroundAxis(baseRay, flexAxis, -predMcp));
        const p1 = v3.add(mcpPos, v3.scale(dir1, rest[0] * (palmLen / 0.095)));

        const dir2 = v3.norm(rotateAroundAxis(dir1, flexAxis, -predPip));
        const p2 = v3.add(p1, v3.scale(dir2, rest[1] * (palmLen / 0.095)));

        const dir3 = v3.norm(rotateAroundAxis(dir2, flexAxis, -predDip));
        const p3 = v3.add(p2, v3.scale(dir3, rest[2] * (palmLen / 0.095)));

        out[chain[1]] = p1;
        out[chain[2]] = p2;
        out[chain[3]] = p3;
      }
    }

    this.prevWorldPoints = out.map((p) => ({ ...p }));
    this.prevAngles = computeFingerAngles(out, basis);
    this.prevTimestampMs = timestampMs;

    return { points: out, predictedFingers: predicted };
  }
}

export function buildDenseHandManifold(points: Vec3[], basis: HandBasis): DenseHandManifold {
  const wrist = points[0];
  const wristHalf = Math.max(v3.dist(points[5], points[17]) * 0.42, 0.026);
  const wristRadial = v3.add(wrist, v3.scale(basis.xAxis, -wristHalf));
  const wristUlnar = v3.add(wrist, v3.scale(basis.xAxis, wristHalf));

  const metacarpalMids: [Vec3, Vec3, Vec3, Vec3] = [
    v3.add(v3.lerp(wrist, points[5], 0.56), v3.scale(basis.zAxis, 0.008)),
    v3.add(v3.lerp(wrist, points[9], 0.56), v3.scale(basis.zAxis, 0.01)),
    v3.add(v3.lerp(wrist, points[13], 0.56), v3.scale(basis.zAxis, 0.009)),
    v3.add(v3.lerp(wrist, points[17], 0.56), v3.scale(basis.zAxis, 0.007)),
  ];

  const phalanxMidpoints: Vec3[] = [];
  for (const chain of FINGER_CHAINS) {
    phalanxMidpoints.push(v3.lerp(points[chain[0]], points[chain[1]], 0.5));
    phalanxMidpoints.push(v3.lerp(points[chain[1]], points[chain[2]], 0.5));
    phalanxMidpoints.push(v3.lerp(points[chain[2]], points[chain[3]], 0.5));
  }

  const thenarCenter = v3.lerp(points[0], points[2], 0.55);
  const hypothenarCenter = v3.lerp(points[0], points[17], 0.48);

  return {
    wristRadial,
    wristUlnar,
    metacarpalMids,
    phalanxMidpoints,
    thenarCenter,
    hypothenarCenter,
  };
}

/**
 * Computes relative screen overlap and depth difference between two hands
 * so foreground occlusion ordering is physically calibrated.
 */
export function computeInterHandOcclusion(
  handA: HandKinematicsFrame,
  handB: HandKinematicsFrame,
): { closerHand: Handedness; overlapScore: number; depthDeltaCm: number } {
  let minAx = 1, maxAx = 0, minAy = 1, maxAy = 0;
  let minBx = 1, maxBx = 0, minBy = 1, maxBy = 0;

  for (let i = 0; i < 21; i++) {
    const a = handA.normPoints[i];
    const b = handB.normPoints[i];
    if (a.x < minAx) minAx = a.x;
    if (a.x > maxAx) maxAx = a.x;
    if (a.y < minAy) minAy = a.y;
    if (a.y > maxAy) maxAy = a.y;

    if (b.x < minBx) minBx = b.x;
    if (b.x > maxBx) maxBx = b.x;
    if (b.y < minBy) minBy = b.y;
    if (b.y > maxBy) maxBy = b.y;
  }

  const ix = Math.max(0, Math.min(maxAx, maxBx) - Math.max(minAx, minBx));
  const iy = Math.max(0, Math.min(maxAy, maxBy) - Math.max(minAy, minBy));
  const interArea = ix * iy;
  const areaA = Math.max((maxAx - minAx) * (maxAy - minAy), 1e-5);
  const areaB = Math.max((maxBx - minBx) * (maxBy - minBy), 1e-5);
  const overlapScore = clamp(interArea / Math.min(areaA, areaB), 0, 1);

  const depthDeltaCm = handB.depthCm - handA.depthCm;
  const closerHand: Handedness =
    handA.depthCm <= handB.depthCm ? handA.handedness : handB.handedness;

  return { closerHand, overlapScore, depthDeltaCm };
}

/**
 * Maps MediaPipe normalized landmarks [0..1] + metric world landmarks into Three.js camera-space coordinates.
 */
export function unprojectHandToWorld(
  normLandmarks: Vec3[],
  worldLandmarks: Vec3[],
  viewportWidth: number,
  viewportHeight: number,
  verticalFovDeg = 50,
  mirrorX = true,
  calibratedPalmLenCm?: number,
  calibratedPalmWidCm?: number,
): { worldPoints: Vec3[]; depthCm: number; palmLengthCm: number; palmWidthCm: number; worldScale: number } {
  const { depthCm, palmLengthCm, palmWidthCm } = computePinholeDepthCm(
    normLandmarks,
    worldLandmarks,
    viewportWidth,
    viewportHeight,
    verticalFovDeg,
    calibratedPalmLenCm,
    calibratedPalmWidCm,
  );

  const depthM = depthCm / 100;
  const aspect = viewportWidth / Math.max(viewportHeight, 1);
  const halfH = Math.tan(((verticalFovDeg * Math.PI) / 180) / 2) * depthM;
  const halfW = halfH * aspect;

  const wristNorm = normLandmarks[0];
  const ndcX = (mirrorX ? 1 - wristNorm.x : wristNorm.x) * 2 - 1;
  const ndcY = 1 - wristNorm.y * 2;

  const anchorWorld: Vec3 = {
    x: ndcX * halfW,
    y: ndcY * halfH,
    z: -depthM,
  };

  const w0 = worldLandmarks[0];
  const worldPoints: Vec3[] = new Array(21);
  for (let i = 0; i < 21; i++) {
    const wi = worldLandmarks[i];
    const dx = (wi.x - w0.x) * (mirrorX ? -1 : 1);
    const dy = -(wi.y - w0.y);
    const dz = -(wi.z - w0.z);
    worldPoints[i] = {
      x: anchorWorld.x + dx,
      y: anchorWorld.y + dy,
      z: anchorWorld.z + dz,
    };
  }

  const worldScale = clamp(palmLengthCm / 9.5, 0.72, 1.35);

  return { worldPoints, depthCm, palmLengthCm, palmWidthCm, worldScale };
}

/**
 * Complete kinematic analysis of a single tracked hand frame, with optional biomechanical occlusion prediction.
 */
export function computeHandKinematics(
  normLandmarks: Vec3[],
  worldLandmarks: Vec3[],
  handedness: Handedness,
  timestampMs: number,
  viewportWidth: number,
  viewportHeight: number,
  prevFrame?: { palmCenter: Vec3; timestampMs: number; forearmBasis?: HandBasis } | null,
  verticalFovDeg = 50,
  mirrorX = true,
  predictor?: HandKinematicPredictor,
): HandKinematicsFrame {
  const cal = predictor?.getCalibratedPalm();
  const { worldPoints: rawWorldPoints, depthCm, palmLengthCm, palmWidthCm, worldScale } =
    unprojectHandToWorld(
      normLandmarks,
      worldLandmarks,
      viewportWidth,
      viewportHeight,
      verticalFovDeg,
      mirrorX,
      cal?.palmLenCm,
      cal?.palmWidCm,
    );

  const initialBasis = computeHandBasis(rawWorldPoints, handedness);
  const { points: worldPoints, predictedFingers } = predictor
    ? predictor.stabilizeAndPredict(rawWorldPoints, initialBasis, timestampMs)
    : {
        points: rawWorldPoints,
        predictedFingers: [false, false, false, false, false] as [
          boolean,
          boolean,
          boolean,
          boolean,
          boolean,
        ],
      };

  const basis = computeHandBasis(worldPoints, handedness);
  const dorsalFacingCamera = clamp(basis.zAxis.z, -1, 1);
  predictor?.updateCalibration(palmLengthCm, palmWidthCm, dorsalFacingCamera);

  const dtSec =
    prevFrame && timestampMs > prevFrame.timestampMs
      ? Math.max((timestampMs - prevFrame.timestampMs) / 1000, 1 / 120)
      : 1 / 60;

  const forearmBasis = computeDecoupledForearmBasis(
    worldPoints,
    basis,
    prevFrame?.forearmBasis ?? null,
    dtSec,
  );

  const wristPos = worldPoints[0];
  const palmCenter: Vec3 = {
    x: (worldPoints[0].x + worldPoints[5].x + worldPoints[9].x + worldPoints[13].x + worldPoints[17].x) / 5,
    y: (worldPoints[0].y + worldPoints[5].y + worldPoints[9].y + worldPoints[13].y + worldPoints[17].y) / 5,
    z: (worldPoints[0].z + worldPoints[5].z + worldPoints[9].z + worldPoints[13].z + worldPoints[17].z) / 5,
  };
  const dorsalCenter = v3.add(palmCenter, v3.scale(basis.zAxis, 0.018 * worldScale));

  const palmLenM = Math.max(v3.dist(worldPoints[0], worldPoints[9]), 0.04);
  const fingertipDistanceMatrix = computeFingertipDistanceMatrix(worldPoints, palmLenM);
  const fingers = computeFingerAngles(worldPoints, basis);

  const pinchApertureNorm = fingertipDistanceMatrix[0][1];
  const snapApertureNorm = fingertipDistanceMatrix[0][2];
  const indexToWristNorm = v3.dist(worldPoints[8], worldPoints[0]) / palmLenM;
  const middleToWristNorm = v3.dist(worldPoints[12], worldPoints[0]) / palmLenM;

  // Choose active 2-finger pinch midpoint (thumb+index or thumb+middle)
  const pinchPoint =
    pinchApertureNorm <= snapApertureNorm + 0.08
      ? v3.lerp(worldPoints[4], worldPoints[8], 0.5)
      : v3.lerp(worldPoints[4], worldPoints[12], 0.5);

  const normPoints = normLandmarks.map((n) => ({
    x: mirrorX ? 1 - n.x : n.x,
    y: n.y,
    z: n.z,
  }));
  const indexAimNorm = { ...normPoints[8] };

  const fingerCurlAverage =
    (fingers[1].curl + fingers[2].curl + fingers[3].curl + fingers[4].curl) / 4;

  let palmVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  let handSpeedCms = 0;
  if (prevFrame && timestampMs > prevFrame.timestampMs) {
    palmVelocity = v3.scale(v3.sub(palmCenter, prevFrame.palmCenter), 1 / dtSec);
    handSpeedCms = v3.len(palmVelocity) * 100;
  }

  const isPinching = Math.min(pinchApertureNorm, snapApertureNorm) < 0.39;
  const isOpenPalm = fingerCurlAverage < 0.28 && fingers[0].curl < 0.48;
  const isFist = fingerCurlAverage > 0.68;
  const denseManifold = buildDenseHandManifold(worldPoints, basis);

  return {
    handedness,
    timestampMs,
    worldPoints,
    normPoints,
    denseManifold,
    predictedFingers,
    basis,
    forearmBasis,
    wristPos,
    palmCenter,
    dorsalCenter,
    depthCm,
    palmLengthCm,
    palmWidthCm,
    handAspectRatio: palmLengthCm / Math.max(palmWidthCm, 0.1),
    worldScale,
    fingertipDistanceMatrix,
    pinchApertureNorm,
    snapApertureNorm,
    indexToWristNorm,
    middleToWristNorm,
    pinchPoint,
    indexAimNorm,
    fingers,
    fingerCurlAverage,
    dorsalFacingCamera,
    handSpeedCms,
    palmVelocity,
    isPinching,
    isOpenPalm,
    isFist,
  };
}

/**
 * Dual-Finger (First Finger = Index, Second Finger = Middle) Snap Detector.
 * Instantiated per hand so BOTH hands can trigger a snap with EITHER thumb+index OR thumb+middle!
 */
export class SnapDetector {
  private phase: SnapPhase = 'IDLE';
  private cockedAtMs = 0;
  private cockedFinger: SnapFingerType | null = null;
  private lastSnapMs = -10_000;
  private prevTimestampMs = 0;
  private prevIndexAperture = 1.0;
  private prevMiddleAperture = 1.0;
  private prevIndexToWrist = 1.65;
  private prevMiddleToWrist = 1.7;
  private charge = 0;

  constructor(private readonly cooldownMs = 2000) {}

  reset(): void {
    this.phase = 'IDLE';
    this.cockedAtMs = 0;
    this.cockedFinger = null;
    this.charge = 0;
    this.prevTimestampMs = 0;
  }

  update(frame: HandKinematicsFrame): SnapTelemetry {
    const now = frame.timestampMs;
    const dtSec =
      this.prevTimestampMs > 0 ? Math.max((now - this.prevTimestampMs) / 1000, 1 / 120) : 1 / 60;

    const indexSepVel =
      this.prevTimestampMs > 0 ? (frame.pinchApertureNorm - this.prevIndexAperture) / dtSec : 0;
    const midSepVel =
      this.prevTimestampMs > 0 ? (frame.snapApertureNorm - this.prevMiddleAperture) / dtSec : 0;

    const indexDropRate =
      this.prevTimestampMs > 0 ? (this.prevIndexToWrist - frame.indexToWristNorm) / dtSec : 0;
    const midDropRate =
      this.prevTimestampMs > 0 ? (this.prevMiddleToWrist - frame.middleToWristNorm) / dtSec : 0;

    this.prevTimestampMs = now;
    this.prevIndexAperture = frame.pinchApertureNorm;
    this.prevMiddleAperture = frame.snapApertureNorm;
    this.prevIndexToWrist = frame.indexToWristNorm;
    this.prevMiddleToWrist = frame.middleToWristNorm;

    const inCooldown = now - this.lastSnapMs < this.cooldownMs;
    let triggered = false;
    let snappedFinger: SnapFingerType | null = null;

    // Supporting fingers curled (ring/pinky when middle snaps; middle/ring/pinky when index snaps)
    const ringPinkyCurled = (frame.fingers[3].curl + frame.fingers[4].curl) * 0.5 > 0.25;
    const middleCurled = frame.fingers[2].curl > 0.25;

    const middleCompressed = frame.snapApertureNorm < 0.42 && ringPinkyCurled;
    const indexCompressed = frame.pinchApertureNorm < 0.4 && (ringPinkyCurled || middleCurled);
    const anyCompressed = middleCompressed || indexCompressed;

    let activeSepVel = Math.max(indexSepVel, midSepVel);
    let activeDropRate = Math.max(indexDropRate, midDropRate);

    if (inCooldown) {
      this.phase = 'IDLE';
      this.cockedFinger = null;
      this.charge = Math.max(0, this.charge - dtSec * 3.5);
    } else if (this.phase === 'IDLE') {
      if (anyCompressed) {
        this.phase = 'COCKED';
        this.cockedAtMs = now;
        this.cockedFinger =
          middleCompressed && frame.snapApertureNorm <= frame.pinchApertureNorm + 0.04
            ? 'middle'
            : 'index';
        this.charge = clamp(this.charge + dtSec * 3.2, 0.28, 1);
      } else {
        this.charge = Math.max(0, this.charge - dtSec * 2.5);
      }
    } else if (this.phase === 'COCKED') {
      if (anyCompressed) {
        this.cockedAtMs = now;
        if (middleCompressed && !indexCompressed) this.cockedFinger = 'middle';
        else if (indexCompressed && !middleCompressed) this.cockedFinger = 'index';
        this.charge = clamp(this.charge + dtSec * 2.8, 0.35, 1);
      } else {
        const elapsedSinceCock = now - this.cockedAtMs;

        const useMiddle =
          this.cockedFinger === 'middle' ||
          (midSepVel > indexSepVel && frame.snapApertureNorm > 0.44);

        const sepVel = useMiddle ? midSepVel : indexSepVel;
        const dropRate = useMiddle ? midDropRate : indexDropRate;
        const curAperture = useMiddle ? frame.snapApertureNorm : frame.pinchApertureNorm;
        const curToWrist = useMiddle ? frame.middleToWristNorm : frame.indexToWristNorm;

        activeSepVel = sepVel;
        activeDropRate = dropRate;

        const strongSeparation = sepVel > 1.25 && curAperture > 0.44;
        const fingerStrikeOrFlick = dropRate > 0.45 || curToWrist < 1.38 || sepVel > 2.25;

        if (elapsedSinceCock <= 480 && strongSeparation && fingerStrikeOrFlick) {
          this.phase = 'SNAPPED';
          this.lastSnapMs = now;
          this.charge = 1;
          triggered = true;
          snappedFinger = useMiddle ? 'middle' : 'index';
        } else if (elapsedSinceCock > 520) {
          this.phase = 'IDLE';
          this.cockedFinger = null;
          this.charge = Math.max(0, this.charge - dtSec * 2.5);
        }
      }
    } else if (this.phase === 'SNAPPED') {
      this.phase = 'IDLE';
      this.cockedFinger = null;
      this.charge = 0;
    }

    const snapOrigin =
      snappedFinger === 'index' || this.cockedFinger === 'index'
        ? v3.lerp(frame.worldPoints[4], frame.worldPoints[8], 0.5)
        : v3.lerp(frame.worldPoints[4], frame.worldPoints[12], 0.5);

    return {
      phase: this.phase,
      triggered,
      snappedFinger,
      charge: this.charge,
      snapSeparationVelocity: activeSepVel,
      middleToPalmDropRate: activeDropRate,
      snapOrigin,
    };
  }
}
