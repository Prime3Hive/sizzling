import { StatusPill, type Tone } from '@/components/shell/ui';
import { daysToExpiry } from '@/lib/production';
import type { Lot } from '@/hooks/useProductionData';

export default function ExpiryPill({ lot }: { lot: Lot }) {
  const days = daysToExpiry(lot.expires_on);
  if (days === null) return <span className="text-muted-foreground">No expiry</span>;
  const tone: Tone = days < 0 ? 'bad' : days <= 3 ? 'pending' : 'neutral';
  const label = days < 0 ? `Expired ${-days}d ago` : days === 0 ? 'Expires today' : `${days}d left`;
  return <StatusPill tone={tone} label={label} className="normal-case" />;
}
