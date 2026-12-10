import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';

interface SpringModalSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  reduceMotion?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  tall?: boolean;
}

export function SpringModalSheet({
  open, title, subtitle, maxWidthClass = 'sm:max-w-xl', reduceMotion, onClose, children, footer, tall
}: SpringModalSheetProps) {
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const back = (event: Event) => {
      const sheets = document.querySelectorAll('[data-aura-sheet]');
      if (sheets[sheets.length - 1] !== layer.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('auraBack', back, true);
    return () => window.removeEventListener('auraBack', back, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus({ preventScroll: true });
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div data-aura-sheet ref={layer} className="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
        if (event.key !== 'Tab') return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(
          'section button:not(:disabled),section input:not(:disabled),section select,section textarea,section a[href],section summary'
        )].filter((element) => element.getClientRects().length > 0);
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16 }}
        onClick={onClose} className="absolute inset-0 bg-[#141413]/35 backdrop-blur-[1.5px]" aria-hidden="true" />
      <motion.section role="dialog" aria-modal="true" aria-labelledby={titleId}
        initial={reduceMotion ? { opacity: 0 } : { y: '100%' }}
        animate={{ opacity: 1, y: 0 }}
        transition={reduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 420, damping: 40 }}
        className={'relative flex w-full flex-col overflow-hidden rounded-t-[24px] border border-hairline bg-canvas text-fg sm:rounded-[22px] ' + maxWidthClass}
        style={{ maxHeight: 'calc(100% - var(--safe-top) - var(--ime-bottom))',
          minHeight: tall ? 'min(67dvh, 600px)' : undefined,
          boxShadow: 'var(--sheet-shadow)',
          marginBottom: 'var(--ime-bottom)', paddingBottom: 'var(--safe-bottom)' }}>
        <div className="flex justify-center pt-2.5 sm:hidden"><span className="h-1 w-9 rounded-full bg-hairline" /></div>
        <header className="flex min-h-[58px] shrink-0 items-center justify-between gap-2 px-5">
          <div className="min-w-0 pt-1">
            <h2 id={titleId} className="aura-serif text-[22px] leading-snug text-fg">{title}</h2>
            {subtitle && <p className="mt-0.5 text-caption text-muted">{subtitle}</p>}
          </div>
          <button ref={closeButton} type="button" aria-label="关闭" onClick={onClose} className="aura-sunk-circle -mr-1">
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-2">{children}</div>
        {footer && <div className="shrink-0 px-5 pb-3 pt-2">{footer}</div>}
      </motion.section>
    </div>, document.body
  );
}
