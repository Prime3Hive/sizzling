import { useCallback, useEffect, useState } from 'react';
import { useMediaQuery } from './use-media-query';

/**
 * True from the first time the element comes into view, and for good after
 * that. Charts below the fold wait for the reader instead of drawing unseen.
 * Printing counts as being seen, so a page never prints with an empty chart.
 */
export function useSeen<T extends Element>(): [(el: T | null) => void, boolean] {
  const [el, setEl] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!el || seen) return;
    const show = () => setSeen(true);
    if (typeof IntersectionObserver === 'undefined') { show(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) show(); }, { threshold: 0.15 });
    io.observe(el);
    window.addEventListener('beforeprint', show);
    return () => { io.disconnect(); window.removeEventListener('beforeprint', show); };
  }, [el, seen]);
  return [useCallback((node: T | null) => setEl(node), []), seen];
}

/**
 * The one motion every Recharts series uses. Spread it on <Bar>, <Line>,
 * <Area> and <Pie>: `<Bar {...motion()} />`, `<Bar {...motion(1)} />` for a
 * second series that follows the first. Axes, grid and labels never move, and
 * nothing moves for people who ask their device for less motion.
 */
export function useChartMotion() {
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  return useCallback((order = 0) => ({
    isAnimationActive: !still,
    animationBegin: order * 90,
    animationDuration: 700,
    animationEasing: 'ease-out' as const,
  }), [still]);
}
