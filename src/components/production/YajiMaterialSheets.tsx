import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { FormSheet, Field } from '@/components/ui/form-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { fmtQty, toBase } from '@/lib/production';
import { formatNairaCompact } from '@/lib/currency';
import { STANDARD_UNITS, normaliseUnit } from '@/lib/units';
import { addYajiMaterial, moveStockToYaji, setYajiMaterial } from '@/lib/yaji';
import type { ProdItem } from '@/hooks/useProductionData';
import UnitSelect from './UnitSelect';

/** One save per click, however fast the second click comes. */
function useSave(onDone: () => void) {
  const { toast } = useToast();
  const running = useRef(false);
  const [saving, setSaving] = useState(false);
  const save = async (fn: () => Promise<unknown>, done: string) => {
    if (running.current) return;
    running.current = true; setSaving(true);
    try { await fn(); toast({ title: done }); onDone(); }
    catch (e) { toast({ title: 'Could not save that', description: (e as Error).message, variant: 'destructive' }); }
    finally { running.current = false; setSaving(false); }
  };
  return { save, saving };
}

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: ProdItem[];
  onSaved: () => void;
}

function Footer({ onCancel, onSave, saving, disabled, label }: {
  onCancel: () => void; onSave: () => void; saving: boolean; disabled: boolean; label: string;
}) {
  return (
    <div className="flex justify-end gap-2.5">
      <Button variant="outline" className="flex-1 sm:flex-none" onClick={onCancel}>Cancel</Button>
      <Button className="flex-[2] sm:flex-none" onClick={onSave} disabled={saving || disabled}>
        {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{label}
      </Button>
    </div>
  );
}

/** A new raw material for Yaji or, with access, one already in the main store. */
export function AddMaterialSheet({ open, onOpenChange, items, onSaved, canTag }: SheetProps & { canTag: boolean }) {
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('kg');
  const [itemId, setItemId] = useState('');
  const { save, saving } = useSave(() => { onOpenChange(false); onSaved(); });

  useEffect(() => { if (open) { setMode('new'); setName(''); setUnit('kg'); setItemId(''); } }, [open]);

  const options = useMemo(() => items
    .filter((i) => i.product_line !== 'yaji' && !i.for_sale)
    .map((i) => ({ value: i.id, label: i.name, hint: `${fmtQty(i.stock)} ${i.uom} on hand` })), [items]);
  const existing = canTag && mode === 'existing';

  return (
    <FormSheet open={open} onOpenChange={onOpenChange} dirty={!!name.trim() || !!itemId}
      title="Add a Yaji raw material" description="Only the items listed here can go into a Yaji batch."
      footer={<Footer onCancel={() => onOpenChange(false)} saving={saving} label="Add"
        disabled={existing ? !itemId : name.trim().length < 2}
        onSave={() => (existing
          ? save(() => setYajiMaterial(itemId, true), 'Added to the Yaji raw materials')
          : save(() => addYajiMaterial(name, unit), 'Raw material added'))} />}>
      <div className="space-y-4">
        {canTag && (
          <Field id="ym-mode" label="Which item">
            <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
              <SelectTrigger id="ym-mode"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="new">A new item, kept for Yaji only</SelectItem>
                <SelectItem value="existing">An item already in inventory</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        )}
        {existing ? (
          <Field id="ym-item" label="Item" required
            hint="All of its stock becomes Yaji stock. If the kitchen uses it too, add a new item instead and move some across.">
            <SearchableSelect id="ym-item" options={options} value={itemId} onChange={setItemId} title="Choose an item" placeholder="Choose an item…" />
          </Field>
        ) : (<>
          <Field id="ym-name" label="Name" required hint="If the main store has the same item, name this one with (Yaji) after it.">
            <Input id="ym-name" value={name} placeholder="e.g. Dry pepper (Yaji)" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field id="ym-unit" label="Counted in" required hint="Weighed items in kg. Recipes can still use grams.">
            <Select value={unit} onValueChange={setUnit}>
              <SelectTrigger id="ym-unit"><SelectValue /></SelectTrigger>
              <SelectContent>{STANDARD_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </>)}
      </div>
    </FormSheet>
  );
}

/** Take stock out of the main store and into Yaji, at its cost. */
export function MoveToYajiSheet({ open, onOpenChange, items, onSaved, initialTo }: SheetProps & { initialTo: string | null }) {
  const [to, setTo] = useState('');
  const [from, setFrom] = useState('');
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState({ name: '', factor: 1 });
  const [note, setNote] = useState('');
  const { save, saving } = useSave(() => { onOpenChange(false); onSaved(); });

  useEffect(() => {
    if (open) { setTo(initialTo ?? ''); setFrom(''); setQty(''); setUnit({ name: '', factor: 1 }); setNote(''); }
  }, [open, initialTo]);

  const target = items.find((i) => i.id === to);
  const source = items.find((i) => i.id === from);
  const toOptions = useMemo(() => items
    .filter((i) => i.product_line === 'yaji' && !i.for_sale)
    .map((i) => ({ value: i.id, label: i.name, hint: `${fmtQty(i.stock)} ${i.uom} on hand` })), [items]);
  // Only what the move accepts: in the main store, in stock, same unit.
  const fromOptions = useMemo(() => items
    .filter((i) => i.product_line !== 'yaji' && !i.for_sale && i.stock > 0
      && (!target || normaliseUnit(i.uom) === normaliseUnit(target.uom)))
    .map((i) => ({ value: i.id, label: i.name, hint: `${fmtQty(i.stock)} ${i.uom} in the main store` })), [items, target]);

  const base = toBase(Number(qty) || 0, unit.factor);
  const tooMuch = !!source && base > source.stock;

  return (
    <FormSheet open={open} onOpenChange={onOpenChange} dirty={!!from || !!qty}
      title="Move from the main store" description="The stock keeps its cost, so the books don’t change."
      footer={<Footer onCancel={() => onOpenChange(false)} saving={saving} label="Move stock"
        disabled={!target || !source || !(base > 0) || tooMuch}
        onSave={() => save(() => moveStockToYaji(from, to, base, note), 'Stock moved to Yaji')} />}>
      <div className="space-y-4">
        <Field id="mv-to" label="Yaji raw material" required>
          <SearchableSelect id="mv-to" options={toOptions} value={to} title="Yaji raw material" placeholder="Choose…"
            onChange={(v) => { setTo(v); setFrom(''); setQty(''); setUnit({ name: '', factor: 1 }); }} />
        </Field>
        <Field id="mv-from" label="Take it from" required
          hint={target && fromOptions.length === 0 ? `Nothing in the main store is in stock and counted in ${target.uom}.` : undefined}>
          <SearchableSelect id="mv-from" options={fromOptions} value={from} title="Main store item" placeholder="Choose…"
            onChange={(v) => { setFrom(v); setUnit({ name: items.find((i) => i.id === v)?.uom ?? '', factor: 1 }); }} />
        </Field>
        <Field id="mv-qty" label="Quantity" required
          error={tooMuch && source ? `Only ${fmtQty(source.stock)} ${source.uom} in the main store.` : null}
          hint={source && base > 0 && source.cost > 0 ? `Worth ${formatNairaCompact(base * source.cost)}` : undefined}>
          <div className="flex gap-2">
            <Input id="mv-qty" type="number" inputMode="decimal" min="0" step="any" className="min-w-0 flex-1" value={qty} onChange={(e) => setQty(e.target.value)} />
            {source && <UnitSelect units={source.units} value={unit.name || source.uom} label="Unit" className="w-36 shrink-0" onChange={setUnit} />}
          </div>
        </Field>
        <Field id="mv-note" label="Note">
          <Input id="mv-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </FormSheet>
  );
}
