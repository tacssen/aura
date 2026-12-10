import { useEffect, useId, useRef, useState } from 'react';
import { motion, useMotionValue, useSpring } from 'framer-motion';
import type { AvatarFace, AvatarMediaType } from '../types';
import { openImage, paintPortrait } from '../utils/avatarMotion';

export type AvatarMoodState = 'idle' | 'thinking' | 'speaking' | 'listening';
const sizes = { hero: 'var(--aura-hero-size)', header: 28, panel: 88, mini: 20, call: 240, float: 56 };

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
  const gradientId = useId();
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
  const liveScale = reduceMotion ? 1 : state === 'speaking' ? 1 + audioLevel * 0.04 : 1;
  const ringScale = reduceMotion || state !== 'listening' ? 1 : 1 + audioLevel * 0.25;

  return <motion.div ref={body} layout={size === 'hero' && !reduceMotion} className="relative mx-auto shrink-0"
    style={{ width: pixels, height: pixels, borderRadius: 9999 }}
    transition={{ layout: { type: 'spring', stiffness: 260, damping: 30 } }}> 
    {glow && <motion.div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full"
      animate={{ scale: state === 'speaking' ? 1.45 + audioLevel * 0.16 : 1.6 }} transition={{ duration: 0.24 }}>
      <div className="aura-ambient h-full w-full rounded-full"
        style={cover ? { backgroundImage: 'url("' + cover + '")', backgroundSize: 'cover', filter: 'blur(38px) saturate(1.4)' } :
          { background: 'radial-gradient(circle, rgb(var(--fg) / .2), transparent 70%)' }} />
    </motion.div>}
    {glow && !defaultAvatar && <motion.div aria-hidden="true" animate={{ scale: ringScale }} transition={{ type: 'spring', stiffness: 120, damping: 22 }}
      className="pointer-events-none absolute -inset-[7px] rounded-full">
      <div className={'h-full w-full rounded-full border-2 border-accent/40 ' +
        (state === 'thinking' ? 'aura-orbit border-r-transparent border-b-transparent' : 'aura-outline')} />
    </motion.div>}
    <motion.div layoutId={shared && !reduceMotion ? 'aura-avatar' : undefined}
      transition={{ layout: { type: 'spring', stiffness: 260, damping: 30 } }}
      className="relative h-full w-full" style={{ borderRadius: 9999 }}>
      <motion.div style={{ x, y, scale: liveScale, borderRadius: 9999 }}
        className="relative h-full w-full rounded-full">
        <div className={'relative grid h-full w-full place-items-center overflow-hidden rounded-full bg-[#141416] ring-1 ring-inset ring-white/10 ' +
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
            <svg viewBox="0 0 100 100" className="h-[74%] w-[74%]" aria-hidden="true">
              <defs><radialGradient id={gradientId}>
                <stop offset="0%" stopColor="#55555d" stopOpacity=".86" />
                <stop offset="62%" stopColor="#25252a" />
                <stop offset="100%" stopColor="#111114" />
              </radialGradient></defs>
              <circle cx="50" cy="50" r="49" fill={'url(#' + gradientId + ')'} />
              <circle cx="50" cy="50" r="28.4" className={glow && !reduceMotion ? 'aura-orb-ring' : ''}
                fill="none" stroke="#f5f5f5" strokeOpacity=".86" strokeWidth={glow ? 6 : 7} />
            </svg>}
          {glow && !defaultAvatar && !reduceMotion && <span aria-hidden="true" className="aura-gloss pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_40%,rgba(255,255,255,.14)_50%,transparent_60%)]" />}
        </div>
      </motion.div>
    </motion.div>
  </motion.div>;
}
