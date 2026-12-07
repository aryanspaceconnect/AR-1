import * as THREE from 'three';

export interface ProceduralTexturePack {
  nanoMetalBump: THREE.CanvasTexture;
  nanoRoughnessMap: THREE.CanvasTexture;
  nanobotSprite: THREE.CanvasTexture;
  ashFlakeSprite: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generates deterministic high-frequency brushed metal + micro-hex nanotech surface maps
 * and GPU particle sprites with zero external file dependencies.
 */
export function createProceduralTextures(maxAnisotropy: number): ProceduralTexturePack {
  // 1. Micro-hex + brushed titanium bump/roughness map (512x512)
  const size = 512;
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Fine anisotropic brushed metal streaks
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 0; y < size; y++) {
    const lum = Math.floor(118 + rand() * 22);
    bCtx.fillStyle = `rgb(${lum},${lum},${lum})`;
    bCtx.fillRect(0, y, size, 1);
  }
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 18 + rand() * 90;
    const v = rand() > 0.5 ? 156 : 102;
    bCtx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    bCtx.fillRect(x, y, w, 1);
  }

  // Subtle Stark Mark 85 hexagonal nanotech micro-lattice seams
  const hexR = 14;
  const hexH = Math.sqrt(3) * hexR;
  bCtx.strokeStyle = 'rgba(42,42,42,0.34)';
  bCtx.lineWidth = 1.1;
  for (let row = -1; row < size / hexH + 2; row++) {
    for (let col = -1; col < size / (hexR * 1.5) + 2; col++) {
      const cx = col * hexR * 1.5;
      const cy = row * hexH + (col % 2 === 0 ? 0 : hexH * 0.5);
      bCtx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k;
        const px = cx + Math.cos(a) * hexR;
        const py = cy + Math.sin(a) * hexR;
        if (k === 0) bCtx.moveTo(px, py);
        else bCtx.lineTo(px, py);
      }
      bCtx.closePath();
      bCtx.stroke();
    }
  }

  const nanoMetalBump = new THREE.CanvasTexture(bumpCanvas);
  nanoMetalBump.wrapS = THREE.RepeatWrapping;
  nanoMetalBump.wrapT = THREE.RepeatWrapping;
  nanoMetalBump.repeat.set(3, 3);
  nanoMetalBump.anisotropy = Math.min(8, maxAnisotropy);
  nanoMetalBump.colorSpace = THREE.NoColorSpace;

  // Roughness map (micro-variation along seams)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#383838';
  rCtx.fillRect(0, 0, size, size);
  rCtx.globalAlpha = 0.45;
  rCtx.drawImage(bumpCanvas, 0, 0);
  const nanoRoughnessMap = new THREE.CanvasTexture(roughCanvas);
  nanoRoughnessMap.wrapS = THREE.RepeatWrapping;
  nanoRoughnessMap.wrapT = THREE.RepeatWrapping;
  nanoRoughnessMap.repeat.set(3, 3);
  nanoRoughnessMap.anisotropy = Math.min(8, maxAnisotropy);
  nanoRoughnessMap.colorSpace = THREE.NoColorSpace;

  // 2. Hexagonal metallic nanobot sprite (128x128)
  const botCanvas = document.createElement('canvas');
  botCanvas.width = 128;
  botCanvas.height = 128;
  const nCtx = botCanvas.getContext('2d')!;
  const radGrad = nCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  radGrad.addColorStop(0, 'rgba(255,255,255,1)');
  radGrad.addColorStop(0.28, 'rgba(255,245,220,0.92)');
  radGrad.addColorStop(0.55, 'rgba(255,190,110,0.35)');
  radGrad.addColorStop(1, 'rgba(0,0,0,0)');
  nCtx.fillStyle = radGrad;
  nCtx.fillRect(0, 0, 128, 128);

  // Sharp hexagonal nanobot crystal core
  nCtx.fillStyle = '#ffffff';
  nCtx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 3) * k + Math.PI / 6;
    const px = 64 + Math.cos(a) * 28;
    const py = 64 + Math.sin(a) * 28;
    if (k === 0) nCtx.moveTo(px, py);
    else nCtx.lineTo(px, py);
  }
  nCtx.closePath();
  nCtx.fill();

  const nanobotSprite = new THREE.CanvasTexture(botCanvas);
  nanobotSprite.colorSpace = THREE.SRGBColorSpace;

  // 3. Organic irregular torn charcoal ash flake sprite (128x128) for Blip dust
  const ashCanvas = document.createElement('canvas');
  ashCanvas.width = 128;
  ashCanvas.height = 128;
  const aCtx = ashCanvas.getContext('2d')!;
  aCtx.clearRect(0, 0, 128, 128);
  const ashGrad = aCtx.createRadialGradient(60, 62, 6, 64, 64, 52);
  ashGrad.addColorStop(0, 'rgba(255,255,255,0.96)');
  ashGrad.addColorStop(0.55, 'rgba(220,215,210,0.82)');
  ashGrad.addColorStop(0.85, 'rgba(150,145,140,0.35)');
  ashGrad.addColorStop(1, 'rgba(90,85,80,0)');
  aCtx.fillStyle = ashGrad;
  aCtx.beginPath();
  const pts: Array<[number, number]> = [
    [32, 48],
    [54, 28],
    [82, 34],
    [102, 56],
    [94, 82],
    [68, 96],
    [38, 86],
    [24, 66],
  ];
  pts.forEach(([px, py], idx) => {
    if (idx === 0) aCtx.moveTo(px, py);
    else aCtx.lineTo(px, py);
  });
  aCtx.closePath();
  aCtx.fill();

  const ashFlakeSprite = new THREE.CanvasTexture(ashCanvas);
  ashFlakeSprite.colorSpace = THREE.SRGBColorSpace;

  return {
    nanoMetalBump,
    nanoRoughnessMap,
    nanobotSprite,
    ashFlakeSprite,
    dispose: () => {
      nanoMetalBump.dispose();
      nanoRoughnessMap.dispose();
      nanobotSprite.dispose();
      ashFlakeSprite.dispose();
    },
  };
}
