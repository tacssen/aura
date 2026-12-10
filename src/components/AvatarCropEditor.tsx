import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { openImage } from '../utils/avatarMotion';

type Point = { x: number; y: number };
type Crop = Point & { zoom: number };
const frameSize = 300;
const outputSize = 768;

export function AvatarCropEditor({ src, busy, onCancel, onCrop }: {
  src: string;
  busy: boolean;
  onCancel: () => void;
  onCrop: (canvas: HTMLCanvasElement) => Promise<void>;
}) {
  const [image, setImage] = useState<HTMLImageElement>();
  const [error, setError] = useState('');
  const [crop, setCrop] = useState<Crop>({ x: 0, y: 0, zoom: 1 });
  const preview = useRef<HTMLCanvasElement>(null);
  const pointers = useRef(new Map<number, Point>());

  useEffect(() => {
    let valid = true;
    void openImage(src).then((asset) => { if (valid) setImage(asset); })
      .catch(() => { if (valid) setError('无法打开这张照片'); });
    return () => { valid = false; };
  }, [src]);

  const clamp = ({ x, y, zoom }: Crop): Crop => {
    if (!image) return { x: 0, y: 0, zoom: 1 };
    const nextZoom = Math.max(1, Math.min(5, zoom));
    const factor = frameSize / Math.min(image.width, image.height) * nextZoom;
    const dx = (image.width * factor - frameSize) / 2;
    const dy = (image.height * factor - frameSize) / 2;
    return { x: Math.max(-dx, Math.min(dx, x)), y: Math.max(-dy, Math.min(dy, y)), zoom: nextZoom };
  };

  const draw = (canvas: HTMLCanvasElement, asset: HTMLImageElement, position: Crop) => {
    const k = canvas.width / frameSize;
    const factor = canvas.width / Math.min(asset.width, asset.height) * position.zoom;
    const width = asset.width * factor, height = asset.height * factor;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.drawImage(asset, (canvas.width - width) / 2 + k * position.x, (canvas.height - height) / 2 + k * position.y, width, height);
  };

  useEffect(() => {
    if (preview.current && image) draw(preview.current, image, crop);
  }, [crop, image]);

  const locate = (event: PointerEvent<HTMLDivElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width - 0.5) * frameSize,
      y: ((event.clientY - rect.top) / rect.height - 0.5) * frameSize };
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (busy || pointers.current.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, locate(event));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous || busy) return;
    const point = locate(event);
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, point);
    setCrop((current) => {
      if (!other) return clamp({ ...current, x: current.x + point.x - previous.x, y: current.y + point.y - previous.y });
      const oldGap = Math.hypot(other.x - previous.x, other.y - previous.y);
      const newGap = Math.hypot(other.x - point.x, other.y - point.y);
      const nextZoom = Math.max(1, Math.min(5, current.zoom * newGap / Math.max(oldGap, 4)));
      const k = nextZoom / current.zoom;
      return clamp({
        zoom: nextZoom,
        x: (current.x - (previous.x + other.x) / 2) * k + (point.x + other.x) / 2,
        y: (current.y - (previous.y + other.y) / 2) * k + (point.y + other.y) / 2
      });
    });
  };
  const release = (event: PointerEvent<HTMLDivElement>) => pointers.current.delete(event.pointerId);

  return <div className="space-y-4">
    <div className="relative mx-auto aspect-square w-full max-w-[300px] touch-none overflow-hidden rounded-xl bg-s2"
      onPointerDown={start} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <canvas ref={preview} width={outputSize} height={outputSize} className="h-full w-full" />
      <div className="pointer-events-none absolute inset-0 rounded-full ring-[100px] ring-black/55" />
      <div className="pointer-events-none absolute inset-0 rounded-full border border-white/60" />
      <div className="pointer-events-none absolute inset-[15%] rounded-full border border-dashed border-white/65" />
    </div>
    {error ? <p role="alert" className="text-callout text-danger">{error}</p> :
      <p className="text-center text-caption text-fg/55">有脸的话，尽量放在虚线圈里</p>}
    <label className="flex items-center gap-3 text-callout">
      缩放
      <input type="range" min={1} max={5} step={0.01} value={crop.zoom} className="min-w-0 flex-1"
        onChange={(event) => setCrop(clamp({ ...crop, zoom: Number(event.target.value) }))} />
    </label>
    <div className="grid grid-cols-2 gap-2">
      <button type="button" className="aura-secondary" disabled={busy} onClick={onCancel}>返回</button>
      <button type="button" className="aura-primary" disabled={!image || busy} onClick={() => {
        if (preview.current) void onCrop(preview.current);
      }}>{busy ? '正在处理' : '使用照片'}</button>
    </div>
  </div>;
}
