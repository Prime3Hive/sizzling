import { useCallback, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { useSeen } from '@/hooks/useChartMotion';
import { cn } from '@/lib/utils';

/**
 * Holds a chart's space and draws it when it is first scrolled to. Give it the
 * chart's height, so nothing on the page shifts when the chart appears.
 */
export function ChartInView({ height, className, children, ...rest }: {
  height?: number; children: ReactNode;
} & HTMLAttributes<HTMLDivElement>) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div ref={ref} className={cn('w-full min-w-0', className)} style={height ? { height } : undefined} {...rest}>
      {seen ? children : null}
    </div>
  );
}

/**
 * The filled part of a hand-made bar or column. It grows from its base once,
 * when first seen (see .chart-grow in index.css); later changes of value ease.
 */
export function Grow({ from = 'left', order = 0, className, style, ...rest }: {
  from?: 'left' | 'bottom'; order?: number; style?: CSSProperties;
} & HTMLAttributes<HTMLDivElement>) {
  const [watch, seen] = useSeen<HTMLElement>();
  // Watch the track, not the fill: a fill clipped to nothing never counts as visible.
  const ref = useCallback((el: HTMLDivElement | null) => watch(el?.parentElement ?? null), [watch]);
  return (
    <div
      ref={ref}
      data-seen={seen}
      className={cn('chart-grow', from === 'bottom' && 'chart-grow-up', className)}
      style={{ ...style, '--grow-delay': `${Math.min(order, 8) * 60}ms` } as CSSProperties}
      {...rest}
    />
  );
}
