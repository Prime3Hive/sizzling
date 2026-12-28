import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { Lot, ProdItem } from '@/hooks/useProductionData';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { describeInPacks } from '@/lib/production';
import { recordStockMovements } from '@/lib/stockMovements';

/** Use or write off part of a lot. */
export default function LotActionDialog({ lot, item, onClose, onDone, onError }: {
  lot: Lot | null;
  item: ProdItem | null;
  onClose: () => void;
  onDone: (msg: string) => void;
  onError: (e: Error) => void;
}) {
  const [kind, setKind] = useState<'usage' | 'adjustment'>('usage');
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState<string>('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const units = item?.units ?? [];
  const factor = units.find((u) => u.name === unit)?.factor ?? 1;
  const base = (Number(qty) || 0) * factor;
  const tooMuch = !!lot && base > lot.qty_remaining + 1e-9;

  const reset = () => { setKind('usage'); setQty(''); setUnit(''); setNote(''); };

  const save = async () => {
    if (!lot || !item || !(base > 0) || tooMuch) return;
    setSaving(true);
    try {
      await recordStockMovements({
        lines: [{ product_id: lot.product_id, quantity_change: -base, lot_id: lot.id }],
        type: kind,
        note: `${kind === 'usage' ? 'Used' : 'Written off'} from lot ${lot.lot_number}${note.trim() ? ` — ${note.trim()}` : ''}`,
      });
      onDone(kind === 'usage' ? 'Usage recorded' : 'Written off');
      reset(); onClose();
    } catch (e) { onError(e as Error); } finally { setSaving(false); }
  };

  return (
    <Dialog open={!!lot} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Lot {lot?.lot_number}</DialogTitle>
          <DialogDescription>
            {item?.name} · {lot && item ? describeInPacks(lot.qty_remaining, item.units) : ''} left
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>What happened</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="usage">Used / sold (cost of sales)</SelectItem>
                <SelectItem value="adjustment">Spoiled, expired or lost (write-off)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lot-qty">Quantity</Label>
            <div className="flex gap-2">
              <Input id="lot-qty" type="number" inputMode="decimal" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} />
              <Select value={unit || units[0]?.name} onValueChange={setUnit}>
                <SelectTrigger className="w-40" aria-label="Unit"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {units.map((u) => <SelectItem key={u.name} value={u.name}>{u.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {tooMuch && <p className="text-xs text-destructive">More than is left in this lot.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lot-note">Note</Label>
            <Textarea id="lot-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { reset(); onClose(); }}>Cancel</Button>
          <Button onClick={save} disabled={saving || !(base > 0) || tooMuch}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
