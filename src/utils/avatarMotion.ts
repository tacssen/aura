/// <reference types="vite/client" />
import type { AvatarFace, FaceRegion, RoleProfile } from '../types';
import { auraBridge } from '../bridge/auraNative';
import wasmLoader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmBinary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import portableLoader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js?url';
import portableBinary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm?url';

export function openImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

export function avatarPalette(bitmap: CanvasImageSource): RoleProfile['avatarColor'] {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return undefined;
  ctx.drawImage(bitmap, 0, 0, 32, 32);
  const { data } = ctx.getImageData(0, 0, 32, 32);
  const pixels: { r: number; g: number; b: number; saturation: number }[] = [];
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const sum = max + min;
    if (data[i + 3] < 150 || sum < 0.15 || sum > 1.92 || max === min) continue;
    const saturation = (max - min) / (1 - Math.abs(sum - 1));
    pixels.push({ r, g, b, saturation });
  }
  pixels.sort((a, b) => b.saturation - a.saturation);
  const vivid = pixels.slice(0, 80);
  if (!vivid.length) return undefined;
  const [r, g, b] = ['r', 'g', 'b'].map((key) =>
    vivid.reduce((sum, px) => sum + px[key as 'r' | 'g' | 'b'], 0) / vivid.length
  );
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.07) return undefined;
  const hue = ((max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d) * 60 + 360) % 360;
  return { hue, saturation: Math.min(70, (d / (1 - Math.abs(max + min - 1))) * 100) };
}

export async function locateFace(bitmap: CanvasImageSource): Promise<AvatarFace | undefined> {
  const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
  const simd = await FilesetResolver.isSimdSupported();
  const landmarker = await FaceLandmarker.createFromOptions({
    wasmLoaderPath: simd ? wasmLoader : portableLoader,
    wasmBinaryPath: simd ? wasmBinary : portableBinary
  }, {
    baseOptions: { modelAssetPath: '/avatar/face_landmarker.task', delegate: 'CPU' },
    runningMode: 'IMAGE', numFaces: 1, minFaceDetectionConfidence: 0.5
  });
  try {
    const points = landmarker.detect(bitmap as HTMLCanvasElement).faceLandmarks[0];
    if (!points) return undefined;
    const region = (indices: number[], widthScale: number, heightScale: number): FaceRegion => {
      const x = indices.map((i) => points[i].x);
      const y = indices.map((i) => points[i].y);
      const minX = Math.min(...x), maxX = Math.max(...x);
      const minY = Math.min(...y), maxY = Math.max(...y);
      return {
        x: (minX + maxX) / 2, y: (minY + maxY) / 2,
        width: (maxX - minX) * widthScale,
        height: Math.max((maxY - minY) * heightScale, (maxX - minX) * 0.5)
      };
    };
    return {
      eyes: [region([33, 133, 159, 145], 1.12, 2.8), region([362, 263, 386, 374], 1.12, 2.8)],
      mouth: region([61, 291, 0, 17], 1.04, 2.4)
    };
  } finally {
    landmarker.close();
  }
}

export function paintPortrait(
  ctx: CanvasRenderingContext2D, image: HTMLImageElement, size: number, seconds: number,
  face?: AvatarFace, speech = 0, loop = false
) {
  const phase = seconds % (loop ? 4 : 4.8);
  const breath = (1 - Math.cos(Math.PI * 2 * phase / (loop ? 4 : 4.8))) * 0.5;
  const zoom = 1 + breath * 0.018 + speech * 0.035;
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const sx = (image.naturalWidth - side) / 2;
  const sy = (image.naturalHeight - side) / 2;
  ctx.save();
  ctx.translate(size * (1 - zoom) / 2, size * (1 - zoom) / 2);
  ctx.scale(zoom, zoom);
  ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size);
  if (face) {
    const blinkTime = loop ? 2.35 : 2.65;
    const blink = Math.max(0, 1 - Math.abs(phase - blinkTime) / 0.14);
    const regions = [...face.eyes.map((eye) => ({ ...eye, strength: blink * 0.72 })), {
      ...face.mouth, strength: -speech * 0.37
    }];
    for (const area of regions) {
      if (!area.strength || area.width < 0.005 || area.height < 0.005) continue;
      const rows = 10;
      const left = area.x - area.width / 2;
      const top = area.y - area.height / 2;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(area.x * size, area.y * size, area.width * size / 2, area.height * size / 2, 0, 0, Math.PI * 2);
      ctx.clip();
      for (let row = 0; row < rows; row++) {
        const warp = (f: number) => f + Math.sin(f * Math.PI * 2) * area.strength * 0.135;
        const from = row / rows;
        const to = (row + 1) / rows;
        const dest = top + warp(from) * area.height;
        const destHeight = (warp(to) - warp(from)) * area.height;
        ctx.drawImage(image, sx + left * side, sy + (top + from * area.height) * side,
          area.width * side, (to - from) * area.height * side,
          left * size, dest * size, area.width * size, destHeight * size + 1);
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

export async function createAvatarLoop(src: string, face?: AvatarFace): Promise<string> {
  const image = await openImage(src);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 384;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx || typeof MediaRecorder === 'undefined' || !canvas.captureStream) throw new Error('此设备暂时无法保存本机动效');
  const mimeType = ['video/webm;codecs=vp8', 'video/mp4;codecs=avc1.42001f'].find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('此设备暂时无法保存本机动效');
  paintPortrait(ctx, image, 384, 0, face, 0, true);
  const stream = canvas.captureStream(24);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_600_000 });
  const parts: Blob[] = [];
  let timer = 0;
  try {
    const movie = await new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      recorder.onerror = () => reject(new Error('本机动效生成失败'));
      recorder.onstop = () => resolve(new Blob(parts, { type: mimeType.split(';')[0] }));
      recorder.start();
      const started = performance.now();
      const draw = () => {
        const time = (performance.now() - started) / 1000;
        paintPortrait(ctx, image, 384, Math.min(4, time), face, 0, true);
        if (time >= 4 && recorder.state === 'recording') { window.clearInterval(timer); recorder.stop(); }
      };
      timer = window.setInterval(draw, 1000 / 24);
    });
    if (!movie.size) throw new Error('本机动效生成失败');
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('本机动效保存失败'));
      reader.readAsDataURL(movie);
    });
    return (await auraBridge.saveMedia('avatars', 'loop_' + crypto.randomUUID() + (mimeType.includes('mp4') ? '.mp4' : '.webm'), dataUrl)).relPath;
  } finally {
    window.clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
  }
}
