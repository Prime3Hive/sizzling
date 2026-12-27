import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";

import { cn } from "@/lib/utils";
import { useSeen } from "@/hooks/useChartMotion";

const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(({ className, value, ...props }, ref) => {
  // Fills from empty when first seen. Values past either end stay inside the track.
  const [seenRef, seen] = useSeen<HTMLSpanElement>();
  const shown = seen ? Math.max(0, Math.min(100, value || 0)) : 0;
  return (
  <ProgressPrimitive.Root
    ref={ref}
    className={cn("relative h-4 w-full overflow-hidden rounded-full bg-secondary", className)}
    {...props}
  >
    <span ref={seenRef} aria-hidden className="pointer-events-none absolute inset-0" />
    <ProgressPrimitive.Indicator
      className="h-full w-full flex-1 bg-primary transition-transform duration-700 ease-out motion-reduce:transition-none"
      style={{ transform: `translateX(-${100 - shown}%)` }}
    />
  </ProgressPrimitive.Root>
  );
});
Progress.displayName = ProgressPrimitive.Root.displayName;

export { Progress };
