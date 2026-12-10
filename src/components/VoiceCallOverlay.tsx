import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { ChevronDown, FileText, Hand, Mic, MicOff, PhoneOff } from 'lucide-react';

interface VoiceCallOverlayProps {
  roleName: string;
  statusLabel: string;
  transcript: string;
  assistantPreview: string;
  toastBanner: string | null;
  muted: boolean;
  speaking: boolean;
  thinking: boolean;
  listening: boolean;
  audioLevel: number;
  reduceMotion: boolean;
  avatar: ReactNode;
  onMinimize: () => void;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onSwitchToText: () => void;
  onHangUp: () => void;
}

export function VoiceCallOverlay({
  roleName,
  statusLabel,
  transcript,
  assistantPreview,
  toastBanner,
  muted,
  speaking,
  thinking,
  listening,
  audioLevel,
  reduceMotion,
  avatar,
  onMinimize,
  onToggleMute,
  onInterrupt,
  onSwitchToText,
  onHangUp
}: VoiceCallOverlayProps) {
  const canInterrupt = speaking || thinking;
  const barCount = 28;
  const activeAmplitude = muted ? 0.04 : Math.max(listening || speaking ? 0.14 : 0.06, audioLevel);

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="语音通话"
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.22 }}
      className="absolute inset-0 z-[45] flex flex-col overflow-hidden bg-[#171614] px-5 text-[#F4F1EA]"
      style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'max(20px, var(--safe-bottom))' }}
    >
      {/* 柔和温润的暖陶情绪光场 */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <motion.div
          animate={reduceMotion ? undefined : {
            scale: speaking ? 1.15 + audioLevel * 0.22 : listening ? 1.05 + audioLevel * 0.14 : 1,
            opacity: muted ? 0.10 : speaking ? 0.36 : thinking ? 0.28 : 0.22
          }}
          transition={{ duration: 0.35 }}
          className="absolute left-1/2 top-[42%] h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{
            background: speaking
              ? 'radial-gradient(circle, rgba(217, 119, 87, 0.56) 0%, rgba(217, 119, 87, 0) 70%)'
              : thinking
              ? 'radial-gradient(circle, rgba(236, 212, 184, 0.36) 0%, rgba(236, 212, 184, 0) 70%)'
              : 'radial-gradient(circle, rgba(217, 148, 112, 0.38) 0%, rgba(217, 148, 112, 0) 70%)',
            filter: 'blur(42px)'
          }}
        />
      </div>

      {/* 顶栏 */}
      <header className="relative z-10 flex min-h-14 items-center justify-between">
        <div className="w-11" />
        <div className="flex flex-col items-center">
          <span className="aura-serif text-[20px] text-[#F4F1EA]">{roleName}</span>
          <span className="text-caption text-[#ABA79E]">语音通话</span>
        </div>
        <button
          type="button"
          aria-label="收起通话"
          className="grid h-10 w-10 place-items-center rounded-full bg-white/[.08] text-[#F4F1EA]/85 backdrop-blur-md active:bg-white/15"
          onClick={onMinimize}
        >
          <ChevronDown size={20} />
        </button>
      </header>

      {/* 中央虚拟形象、动态声波与实时字幕 */}
      <div className="relative z-10 mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center px-2">
        <div className="relative">
          {!reduceMotion && (listening || speaking) && (
            <motion.span
              aria-hidden="true"
              animate={{ scale: [1, 1.18 + audioLevel * 0.25], opacity: [0.35, 0] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
              className="pointer-events-none absolute -inset-4 rounded-full border border-[#E08666]/35"
            />
          )}
          {avatar}
        </div>

        {/* 状态胶囊 + 声波律动 */}
        <div className="mt-8 flex flex-col items-center gap-3">
          <span
            aria-live="polite"
            className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[.06] px-4 py-1.5 text-subhead text-[#F4F1EA]/90"
          >
            <span
              className={
                'h-2 w-2 rounded-full ' +
                (muted ? 'bg-[#7D7A72]' : speaking ? 'bg-[#E08666]' : thinking ? 'bg-[#E8C784]' : 'bg-[#F4F1EA]')
              }
            />
            {statusLabel}
          </span>

          <div aria-hidden="true" className="flex h-8 items-center justify-center gap-[3px]">
            {Array.from({ length: barCount }, (_, i) => {
              const centerBias = 1 - Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
              const wave = 0.3 + 0.7 * Math.abs(Math.sin((i + 1) * 0.72));
              const h = 4 + activeAmplitude * 26 * (0.25 + 0.75 * centerBias) * wave;
              return (
                <span
                  key={i}
                  className="w-[2.5px] rounded-full bg-white/75 transition-[height] duration-100"
                  style={{ height: `${Math.round(h)}px`, opacity: 0.35 + centerBias * 0.6 }}
                />
              );
            })}
          </div>
        </div>

        {/* 实时字幕区域 */}
        <div className="mt-5 min-h-[58px] w-full text-center">
          {transcript ? (
            <p className="line-clamp-3 text-callout leading-relaxed text-white/85">{transcript}</p>
          ) : assistantPreview ? (
            <p className="line-clamp-3 text-callout leading-relaxed text-white/60">{assistantPreview}</p>
          ) : (
            <p className="text-subhead text-white/40">{muted ? '已静音，点击下方麦克风继续' : '随时开口说话即可'}</p>
          )}
          {toastBanner && (
            <p role="status" className="mt-2 text-caption text-white/65">
              {toastBanner}
            </p>
          )}
        </div>

        {/* 随时打断说话快捷按钮 */}
        {canInterrupt && (
          <motion.button
            type="button"
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            onClick={onInterrupt}
            className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-full border border-white/15 bg-white/15 px-4 text-subhead text-white/95 backdrop-blur-md active:bg-white/20"
          >
            <Hand size={15} />
            <span>打断并说话</span>
          </motion.button>
        )}
      </div>

      {/* 底部触感控制坞 */}
      <div className="relative z-10 mx-auto flex w-full max-w-xs items-center justify-center gap-5 pb-4 pt-3">
        <button
          type="button"
          aria-label={muted ? '取消静音' : '静音'}
          aria-pressed={muted}
          onClick={onToggleMute}
          className={
            'grid h-14 w-14 place-items-center rounded-full border backdrop-blur-md transition-all active:scale-95 ' +
            (muted
              ? 'border-white/25 bg-white text-[#0b0c0f]'
              : 'border-white/15 bg-white/10 text-white/90 hover:bg-white/15')
          }
        >
          {muted ? <MicOff size={22} /> : <Mic size={22} />}
        </button>

        <button
          type="button"
          aria-label="结束通话"
          onClick={onHangUp}
          className="grid h-16 w-16 place-items-center rounded-full bg-[#e0464d] text-white shadow-[0_8px_24px_rgba(224,70,77,0.4)] transition-transform active:scale-95"
        >
          <PhoneOff size={24} />
        </button>

        <button
          type="button"
          aria-label="转文字聊天"
          onClick={onSwitchToText}
          className="grid h-14 w-14 place-items-center rounded-full border border-white/15 bg-white/10 text-white/90 backdrop-blur-md transition-all hover:bg-white/15 active:scale-95"
        >
          <FileText size={21} />
        </button>
      </div>
    </motion.div>
  );
}
