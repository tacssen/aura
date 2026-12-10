import { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useSpring } from 'framer-motion';
import type { AvatarFace, AvatarMediaType } from '../types';
import { openImage, paintPortrait } from '../utils/avatarMotion';

export type AvatarMoodState = 'idle' | 'thinking' | 'speaking' | 'listening';
const sizes = { hero: 'var(--aura-hero-size)', header: 28, panel: 84, mini: 18, call: 224, float: 54 };

/**
 * Aura 原创暖陶与象牙光球（Warm Clay & Ivory Ceramic Orb）：
 * 完全原创图形（无任何第三方 Logo 或星芒图形），在暖象牙纸面与暖炭深色下
 * 呈现温润陶土橘核与流动宣纸光晕，随呼吸、思考、聆听、说话自然起伏。
 */
function AuraWarmOrb({
  state,
  audioLevel,
  reduceMotion,
  visible,
  compact
}: {
  state: AvatarMoodState;
  audioLevel: number;
  reduceMotion: boolean;
  visible: boolean;
  compact: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  const levelRef = useRef(audioLevel);
  stateRef.current = state;
  levelRef.current = audioLevel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = compact ? 96 : 280;
    canvas.width = size;
    canvas.height = size;
    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2;

    let raf = 0;
    let phase = 0;
    let smoothedLevel = 0;
    let lastTs = performance.now();

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      const dark = document.documentElement.classList.contains('dark');
      const curState = stateRef.current;
      const targetLevel = curState === 'speaking' || curState === 'listening' ? levelRef.current : 0;
      smoothedLevel += (targetLevel - smoothedLevel) * 0.18;

      const speed = curState === 'thinking' ? 2.0 : curState === 'speaking' ? 1.55 : curState === 'listening' ? 1.25 : 0.52;
      if (!reduceMotion) phase += dt * speed;

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();

      // 温润陶釉基底
      const baseGrad = ctx.createRadialGradient(cx * 0.72, cy * 0.62, r * 0.08, cx, cy, r);
      if (dark) {
        baseGrad.addColorStop(0, '#3a3028');
        baseGrad.addColorStop(0.58, '#24201c');
        baseGrad.addColorStop(1, '#171513');
      } else {
        baseGrad.addColorStop(0, '#fffdf9');
        baseGrad.addColorStop(0.58, '#f5efe6');
        baseGrad.addColorStop(1, '#e8ded0');
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, size, size);

      // 流动暖陶土橘 + 象牙暖光云
      const amp = (0.18 + smoothedLevel * 0.24) * r;
      const blobs = dark
        ? [
            { x: cx + Math.cos(phase * 0.85) * amp, y: cy + Math.sin(phase * 1.05) * amp, rad: r * (0.76 + smoothedLevel * 0.14), c0: 'rgba(224, 134, 102, 0.56)', c1: 'rgba(224, 134, 102, 0)' },
            { x: cx + Math.sin(phase * 1.15 + 2.2) * amp * 1.05, y: cy + Math.cos(phase * 0.8 + 1.4) * amp, rad: r * 0.68, c0: 'rgba(244, 224, 198, 0.30)', c1: 'rgba(244, 224, 198, 0)' },
            { x: cx + Math.cos(phase * 0.65 + 4.0) * amp * 0.85, y: cy + Math.sin(phase * 1.3 + 3.1) * amp, rad: r * 0.62, c0: 'rgba(186, 118, 86, 0.34)', c1: 'rgba(186, 118, 86, 0)' }
          ]
        : [
            { x: cx + Math.cos(phase * 0.85) * amp, y: cy + Math.sin(phase * 1.05) * amp, rad: r * (0.78 + smoothedLevel * 0.14), c0: 'rgba(217, 119, 87, 0.58)', c1: 'rgba(217, 119, 87, 0)' },
            { x: cx + Math.sin(phase * 1.15 + 2.2) * amp * 1.05, y: cy + Math.cos(phase * 0.8 + 1.4) * amp, rad: r * 0.72, c0: 'rgba(242, 196, 162, 0.56)', c1: 'rgba(242, 196, 162, 0)' },
            { x: cx + Math.cos(phase * 0.65 + 4.0) * amp * 0.85, y: cy + Math.sin(phase * 1.3 + 3.1) * amp, rad: r * 0.66, c0: 'rgba(255, 252, 246, 0.85)', c1: 'rgba(255, 252, 246, 0)' }
          ];

      ctx.globalCompositeOperation = dark ? 'screen' : 'source-over';
      for (const b of blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.rad);
        g.addColorStop(0, b.c0);
        g.addColorStop(1, b.c1);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      }

      // 中心暖光核
      const coreR = r * (0.27 + Math.sin(phase * 1.5) * 0.03 + smoothedLevel * 0.16);
      const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 1.65);
      coreGrad.addColorStop(0, dark ? 'rgba(255, 244, 232, 0.72)' : 'rgba(255, 252, 247, 0.94)');
      coreGrad.addColorStop(0.5, dark ? 'rgba(224, 134, 102, 0.28)' : 'rgba(232, 152, 118, 0.34)');
      coreGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = coreGrad;
      ctx.fillRect(0, 0, size, size);

      // 温润陶瓷内缘细高光
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = dark ? 'rgba(244, 241, 234, 0.14)' : 'rgba(255, 255, 255, 0.82)';
      ctx.lineWidth = Math.max(1.5, size * 0.012);
      ctx.beginPath();
      ctx.arc(cx, cy, r - ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.restore();

      if (!reduceMotion && visible) {
        raf = requestAnimationFrame(drawFrame);
      }
    };

    drawFrame(performance.now());
    return () => cancelAnimationFrame(raf);
  }, [reduceMotion, visible, compact]);

  return <canvas ref={canvasRef} aria-hidden="true" className="h-full w-full" />;
}

export function AuraAvatar({
  size, state, avatarType, mediaUrl, coverUrl, roleName, audioLevel = 0,
  reduceMotion = false, face, shared = false
}: {
  size: keyof typeof sizes; state: AvatarMoodState; avatarType: AvatarMediaType; mediaUrl: string;
  coverUrl: string; roleName: string; audioLevel?: number; reduceMotion?: boolean; face?: AvatarFace; shared?: boolean;
}) {
  const pixels = sizes[size];
  const glow = size === 'hero' || size === 'call' || size === 'panel';
  const animatedPose = size === 'hero' || size === 'call';
  const cover = coverUrl || (avatarType === 'video' ? '' : mediaUrl);
  const defaultAvatar = avatarType === 'default' || (!cover && !mediaUrl);
  const body = useRef<HTMLDivElement>(null);
  const draw = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const [failed, setFailed] = useState('');
  const xTarget = useMotionValue(0), yTarget = useMotionValue(0);
  const x = useSpring(xTarget, { stiffness: 60, damping: 20 });
  const y = useSpring(yTarget, { stiffness: 60, damping: 20 });
  const level = useRef(0);
  level.current = state === 'speaking' ? audioLevel : 0;

  useEffect(() => {
    const next = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', next);
    return () => document.removeEventListener('visibilitychange', next);
  }, []);

  useEffect(() => {
    if (reduceMotion || !visible || !animatedPose) { xTarget.set(0); yTarget.set(0); return; }
    let touching = false;
    const orient = (event: DeviceOrientationEvent) => {
      if (touching) return;
      xTarget.set(Math.max(-4, Math.min(4, (event.gamma || 0) / 9)));
      yTarget.set(Math.max(-4, Math.min(4, ((event.beta || 35) - 35) / 12)));
    };
    const follow = (event: PointerEvent) => {
      if (event.type === 'pointermove' && !touching) return;
      touching = true;
      const rect = body.current?.getBoundingClientRect();
      if (!rect) return;
      xTarget.set(Math.max(-3, Math.min(3, (event.clientX - rect.x - rect.width / 2) / 35)));
      yTarget.set(Math.max(-3, Math.min(3, (event.clientY - rect.y - rect.height / 2) / 35)));
    };
    const release = () => { touching = false; xTarget.set(0); yTarget.set(0); };
    window.addEventListener('deviceorientation', orient, { passive: true });
    window.addEventListener('pointerdown', follow, { passive: true });
    window.addEventListener('pointermove', follow, { passive: true });
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('deviceorientation', orient);
      window.removeEventListener('pointerdown', follow);
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [visible, animatedPose, reduceMotion, xTarget, yTarget]);

  const bendFace = Boolean(face && avatarType === 'image' && animatedPose && visible && !reduceMotion && cover && failed !== cover);
  useEffect(() => {
    if (!bendFace || !draw.current || !face) return;
    let live = true;
    let frame = 0;
    const ctx = draw.current.getContext('2d');
    if (!ctx) return;
    let last = -100;
    void openImage(cover).then((image) => {
      if (!live) return;
      const begin = performance.now();
      const render = (now: number) => {
        if (now - last >= 30) {
          paintPortrait(ctx, image, ctx.canvas.width, (now - begin) / 1000, face, level.current);
          last = now;
        }
        frame = requestAnimationFrame(render);
      };
      frame = requestAnimationFrame(render);
    }).catch(() => { if (live) setFailed(cover); });
    return () => { live = false; cancelAnimationFrame(frame); };
  }, [bendFace, cover, face]);

  const allowDynamic = (animatedPose || size === 'panel') && visible && !reduceMotion;
  const dynamic = allowDynamic && avatarType !== 'image' && mediaUrl && failed !== mediaUrl;
  const liveScale = reduceMotion ? 1 : state === 'speaking' ? 1 + audioLevel * 0.045 : state === 'listening' ? 1 + audioLevel * 0.03 : 1;
  const ringScale = reduceMotion || state !== 'listening' ? 1 : 1 + audioLevel * 0.24;

  return <motion.div ref={body} layout={size === 'hero' && !reduceMotion} className="relative mx-auto shrink-0"
    style={{ width: pixels, height: pixels, borderRadius: 9999 }}
    transition={{ layout: { type: 'spring', stiffness: 260, damping: 30 } }}>
    {glow && <motion.div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full"
      animate={{ scale: state === 'speaking' ? 1.4 + audioLevel * 0.16 : state === 'listening' ? 1.32 + audioLevel * 0.12 : 1.44 }}
      transition={{ duration: 0.24 }}>
      <div className="aura-ambient h-full w-full rounded-full"
        style={cover
          ? { backgroundImage: 'url("' + cover + '")', backgroundSize: 'cover', filter: 'blur(34px) saturate(1.2)' }
          : { background: 'radial-gradient(circle, rgba(217, 119, 87, 0.22) 0%, rgba(235, 210, 185, 0.12) 52%, transparent 74%)', filter: 'blur(16px)' }} />
    </motion.div>}
    {glow && <motion.div aria-hidden="true" animate={{ scale: ringScale }} transition={{ type: 'spring', stiffness: 120, damping: 22 }}
      className="pointer-events-none absolute -inset-[6px] rounded-full">
      <div className={'h-full w-full rounded-full border ' +
        (state === 'thinking'
          ? 'aura-orbit border-2 border-accent/45 border-r-transparent border-b-transparent'
          : 'aura-outline border-hairline')} />
    </motion.div>}
    <motion.div layoutId={shared && !reduceMotion ? 'aura-avatar' : undefined}
      transition={{ layout: { type: 'spring', stiffness: 260, damping: 30 } }}
      className="relative h-full w-full" style={{ borderRadius: 9999 }}>
      <motion.div style={{ x, y, scale: liveScale, borderRadius: 9999 }}
        className="relative h-full w-full rounded-full">
        <div className={'relative grid h-full w-full place-items-center overflow-hidden rounded-full border border-hairline bg-s1 ' +
          (size === 'header' && !reduceMotion ? 'aura-avatar-small' :
            animatedPose && !defaultAvatar && !bendFace && !reduceMotion ? 'aura-breath' : '')}>
          {avatarType === 'video' && dynamic ? <video src={mediaUrl} poster={cover} autoPlay muted loop playsInline
            onError={() => setFailed(mediaUrl)} className="absolute inset-0 h-full w-full object-cover" /> :
            (cover || dynamic) && failed !== (dynamic && avatarType === 'gif' ? mediaUrl : cover) ? <>
              <img src={dynamic && avatarType === 'gif' ? mediaUrl : cover} alt={roleName} draggable={false}
                onError={() => setFailed(dynamic && avatarType === 'gif' ? mediaUrl : cover)}
                className="absolute inset-0 h-full w-full object-cover" />
              {bendFace && <canvas ref={draw} width={384} height={384} className="absolute inset-0 h-full w-full" />}
            </> :
            <AuraWarmOrb
              state={state}
              audioLevel={audioLevel}
              reduceMotion={reduceMotion}
              visible={visible}
              compact={size === 'header' || size === 'mini' || size === 'float'}
            />}
          {glow && !defaultAvatar && !reduceMotion && <span aria-hidden="true" className="aura-gloss pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_40%,rgba(255,255,255,.16)_50%,transparent_60%)]" />}
        </div>
      </motion.div>
    </motion.div>
  </motion.div>;
}
