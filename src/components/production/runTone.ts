import type { Tone } from '@/components/shell/ui';
import type { RunStatus } from '@/lib/production';

export const RUN_TONE: Record<RunStatus, Tone> = {
  submitted: 'pending', approved: 'good', rejected: 'bad', cancelled: 'neutral', reversed: 'neutral',
};
