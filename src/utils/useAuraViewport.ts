import { useEffect } from 'react';

export function useAuraViewport() {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let heightAtRest = window.innerHeight;
    const update = () => {
      const available = viewport?.height || window.innerHeight;
      const nativeIme = Number.parseFloat(root.style.getPropertyValue('--aura-native-ime')) || 0;
      const nativeFrame = Number.parseFloat(root.style.getPropertyValue('--aura-native-frame')) || 0;
      const height = nativeIme > 0 && nativeFrame > nativeIme ? Math.min(available, nativeFrame - nativeIme) : available;
      const editing = document.activeElement?.matches('textarea, input:not([type="checkbox"], [type="range"], [type="file"])');
      if (!nativeIme && !editing) heightAtRest = window.innerHeight;
      heightAtRest = Math.max(heightAtRest, available);
      const keyboard = nativeIme > 0 || Boolean(editing && heightAtRest - available > 150);
      root.style.setProperty('--aura-vvh', height + 'px');
      root.style.setProperty('--aura-vv-top', (viewport?.offsetTop || 0) + 'px');
      root.classList.toggle('aura-keyboard', keyboard);
      root.classList.toggle('aura-compact', keyboard || height < 560);
      root.classList.toggle('aura-tiny', height < 400);
    };
    const reset = () => { heightAtRest = 0; update(); };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('auraViewport', update);
    window.addEventListener('orientationchange', reset);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('auraViewport', update);
      window.removeEventListener('orientationchange', reset);
    };
  }, []);
}
