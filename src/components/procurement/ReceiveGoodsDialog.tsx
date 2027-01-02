import { DateInput } from '@/components/ui/date-input';
import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { formatNairaCompact } from '@/lib/currency';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Checkbox } from '@/components/ui/checkbox';
import { PackageCheck, AlertCircle, AlertTriangle, TrendingUp, TrendingDown } from 'lucide-react';
import type { LPO, LPOItem } from './LPOSheet';
import { useItemUnits } from '@/hooks/useItemUnits';
import { factorOf, fmtQty, normaliseUnit } from '@/lib/units';
import { todayLagos } from '@/lib/dates';
import { checkReceiptLine, usualReceipt, UNUSUAL_RECEIPT_FACTOR } from '@/lib/receiptChecks';

interface ReceiveGoodsDialogProps {
  lpo: LPO | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

interface ReceiveLine {
  lpo_item_id: string;
  item_name: string;
  sku_id: string | null;
  ordered_qty: number;
  already_received: number;
  unit_of_measure: string;
  lpo_unit_price: number;   // original LPO price (read-only reference)
  unit_price: number;       // actual received price (editable)
  qty_receiving: number;
  max_receivable: number;
  /** Stock units in one ordered unit for THIS delivery; '' = the item's pack size. */
  factor: string;
}

export default function ReceiveGoodsDialog({ lpo, open, onOpenChange, onSuccess }: ReceiveGoodsDialogProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [receivedDate, setReceivedDate] = useState(todayLagos());
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<ReceiveLine[]>([]);
  const [saving, setSaving] = useState(false);
  // Nothing is saved until the person has confirmed what goes into stock, and
  // has acknowledged each line that is far above the item's usual delivery.
  const [confirmed, setConfirmed] = useState(false);
  const [acknowledged, setAcknowledged] = useState<Record<string, boolean>>({});
  const { bySku: unitsBySku, ready: unitsReady } = useItemUnits();

  // The order line is in the purchase unit; stock is kept in the stock unit.
  const conv = (l: ReceiveLine) => {
    const u = l.sku_id ? unitsBySku.get(l.sku_id) : undefined;
    const unit = normaliseUnit(l.unit_of_measure);
    const packFactor = factorOf(u, unit);   // null: this item has no such pack size
    const itemFactor = packFactor ?? 1;
    const typed = parseFloat(l.factor);
    const factor = typed > 0 ? typed : itemFactor;
    return {
      u, unit, itemFactor, factor, converts: !!u && unit !== u.stockUnit, stockUnit: u?.stockUnit ?? unit,
      // The conversion is known when the item has this pack size or one was typed for this delivery.
      factorKnown: packFactor != null || typed > 0,
    };
  };

  // Past deliveries of the items on this order, to tell a normal quantity from
  // one that is probably in the wrong unit. Stock-ins only, in stock units.
  const skuIds = useMemo(
    () => [...new Set((lpo?.lpo_items ?? []).map(i => i.sku_id).filter(Boolean))] as string[],
    [lpo],
  );
  const { data: pastReceipts } = useQuery<Record<string, number[]>>({
    queryKey: ['past-receipts', skuIds],
    enabled: open && skuIds.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('inventory_movements')
        .select('quantity_change, created_at, products!inner(sku_id)')
        .eq('movement_type', 'purchase').gt('quantity_change', 0)
        .in('products.sku_id', skuIds)
        .order('created_at', { ascending: false })
        .limit(1000);
      if (error) throw error;
      const out: Record<string, number[]> = {};
      for (const r of data ?? []) {
        const id = r.products?.sku_id;
        if (!id) continue;
        // Deliveries from before the item changed unit are in another unit.
        const reset = unitsBySku.get(id)?.resetAt;
        if (reset && r.created_at < reset) continue;
        (out[id] ??= []).push(Number(r.quantity_change));
      }
      return out;
    },
  });

  const checkLine = (l: ReceiveLine) => {
    const c = conv(l);
    const usual = l.sku_id ? usualReceipt(pastReceipts?.[l.sku_id] ?? []) : null;
    return {
      ...checkReceiptLine({
        qty: l.qty_receiving, unit: c.unit, stocked: !!l.sku_id, stockUnit: c.stockUnit,
        factor: c.factor, factorKnown: c.factorKnown, usual,
      }),
      usual, unit: c.unit, stockUnit: c.stockUnit, factor: c.factor,
    };
  };

  useEffect(() => {
    if (!lpo || !open) return;
    setReceivedDate(todayLagos());
    setNotes('');
    setConfirmed(false);
    setAcknowledged({});

    const items: LPOItem[] = lpo.lpo_items ?? [];
    setLines(
      items.map(item => {
        const maxReceivable = Math.max(0, item.quantity - item.quantity_received);
        return {
          lpo_item_id: item.id,
          item_name: item.item_name,
          sku_id: item.sku_id,
          ordered_qty: item.quantity,
          already_received: item.quantity_received,
          unit_of_measure: item.unit_of_measure,
          lpo_unit_price: item.unit_price,
          unit_price: item.unit_price,
          qty_receiving: maxReceivable,
          max_receivable: maxReceivable,
          factor: '',
        };
      }),
    );
  }, [lpo, open]);

  const totalReceiving = lines.reduce((s, l) => s + l.qty_receiving * l.unit_price, 0);

  const patchLine = (id: string, patch: Partial<ReceiveLine>) => {
    setLines(prev => prev.map(l => l.lpo_item_id === id ? { ...l, ...patch } : l));
    // A changed quantity or conversion is a different receipt: confirm it again.
    if ('qty_receiving' in patch || 'factor' in patch) {
      setConfirmed(false);
      setAcknowledged(a => ({ ...a, [id]: false }));
    }
  };

  const setQty = (id: string, raw: string) => {
    const max = lines.find(l => l.lpo_item_id === id)?.max_receivable ?? 0;
    patchLine(id, { qty_receiving: Math.min(Math.max(0, parseFloat(raw) || 0), max) });
  };

  const setUnitPrice = (id: string, raw: string) =>
    patchLine(id, { unit_price: Math.max(0, parseFloat(raw) || 0) });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lpo) return;

    const activeLines = lines.filter(l => l.qty_receiving > 0);
    if (activeLines.length === 0) {
      toast({ title: 'No quantities entered', variant: 'destructive' });
      return;
    }
    // The same checks the button enforces, in case the form is submitted another way.
    const unconverted = activeLines.find(l => checkLine(l).needsFactor);
    if (unconverted) {
      const c = checkLine(unconverted);
      toast({ title: 'Say how the unit converts', description: `${unconverted.item_name} is stocked in ${c.stockUnit}. Enter how many ${c.stockUnit} are in one ${c.unit}.`, variant: 'destructive' });
      return;
    }
    if (activeLines.some(l => checkLine(l).unusual && !acknowledged[l.lpo_item_id])) {
      toast({ title: 'Check the unusual quantities', description: 'Tick each line that is far above the usual delivery, or correct it.', variant: 'destructive' });
      return;
    }
    if (!confirmed) {
      toast({ title: 'Confirm what goes into stock', description: 'Tick the box under the list of quantities first.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      // 1. Create GRN header
      const receiptNumber = `GRN-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
      const { data: receipt, error: rErr } = await (supabase as any)
        .from('lpo_receipts')
        .insert({
          lpo_id: lpo.id,
          receipt_number: receiptNumber,
          received_date: receivedDate,
          received_by: user?.id,
          notes: notes || null,
          total_received_amount: totalReceiving,
        })
        .select()
        .single();
      if (rErr) throw rErr;

      // 2. Create GRN line items (using actual received prices)
      const receiptItems = activeLines.map(l => {
        const c = conv(l);
        return {
          receipt_id: receipt.id,
          lpo_item_id: l.lpo_item_id,
          item_name: l.item_name,
          quantity_received: l.qty_receiving,
          unit_price: l.unit_price,
          total_price: l.qty_receiving * l.unit_price,
          // Only when this delivery's bag was a different weight from usual.
          ...(unitsReady && c.converts && c.factor !== c.itemFactor ? { conversion_factor: c.factor } : {}),
        };
      });
      const { error: riErr } = await (supabase as any).from('lpo_receipt_items').insert(receiptItems);
      if (riErr) throw riErr;

      // 3. Update lpo_items.quantity_received
      for (const line of activeLines) {
        await (supabase as any)
          .from('lpo_items')
          .update({ quantity_received: line.already_received + line.qty_receiving })
          .eq('id', line.lpo_item_id);
      }

      // 4. Determine new LPO status
      const fullyReceived = lines.every(l => {
        const nowReceived = l.already_received + (activeLines.find(a => a.lpo_item_id === l.lpo_item_id)?.qty_receiving ?? 0);
        return nowReceived >= l.ordered_qty;
      });

      const { error: lpoErr } = await (supabase as any)
        .from('lpos')
        .update({ status: fullyReceived ? 'received' : 'partially_received' })
        .eq('id', lpo.id);
      if (lpoErr) throw lpoErr;

      // 5. The expense is created by the database, not here.
      //
      //    Purchases are direct costs. Inserting the receipt lines above fires
      //    fn_grn_expense, which records exactly ONE expense for this GRN:
      //    amount = value received, dated the GRN date, payee = the LPO's
      //    supplier, category from the LPO (or its items), linked by grn_id.
      //    It posts Dr cost / Cr Cash|Bank when the LPO was paid on the spot,
      //    or Cr Accounts Payable (and a payable to settle) when on credit.
      //    Stock movements carry quantities only, so the cost hits the P&L
      //    once. Do not insert an expense here as well.

      // 6. Record the purchase for inventory analytics.
      //
      //    Stock itself is NOT touched here: the lpo_receipt_items insert above
      //    already restocked `inventory` in the database (fn_restock_receipt_item)
      //    and the sku mirror followed. Adding the quantity to skus again — as
      //    this step used to — showed every receipt twice until the next
      //    movement re-synced the mirror.
      for (const line of activeLines) {
        if (!line.sku_id) continue;

        // In stock units, like every other row in this table.
        const c = conv(line);
        const f = unitsReady ? c.factor : 1;
        await supabase.from('transactions').insert({
          sku_id:           line.sku_id,
          transaction_type: 'PURCHASE',
          quantity:         line.qty_receiving * f,
          unit_price:       line.unit_price / f,
          total_amount:     line.qty_receiving * line.unit_price,
          notes:            `GRN ${receiptNumber} — ${lpo.lpo_number}`,
          user_id:          user?.id,
        });
      }

      // 7. If this LPO was raised from an inventory request and is now fully received,
      //    automatically mark that request as fulfilled.
      if (lpo.inventory_request_id && fullyReceived) {
        const totalQtyReceived = activeLines.reduce((s, l) => s + l.qty_receiving, 0);
        await supabase
          .from('inventory_requests')
          .update({
            status:             'fulfilled',
            fulfilled_quantity: totalQtyReceived,
            fulfilled_date:     receivedDate,
            purchase_cost:      totalReceiving,
          })
          .eq('id', lpo.inventory_request_id);

        qc.invalidateQueries({ queryKey: ['inventory-requests'] });
      }

      toast({
        title: 'Goods received',
        description: `${receiptNumber} · ₦${totalReceiving.toLocaleString('en-NG', { minimumFractionDigits: 2 })} recorded as an expense${(lpo.payment_method ?? 'Credit').toLowerCase() === 'credit' || !lpo.payment_method ? `, owed to ${lpo.supplier_name}` : ''}`,
      });

      qc.invalidateQueries({ queryKey: ['lpos'] });
      qc.invalidateQueries({ queryKey: ['inv-req-skus'] });
      qc.invalidateQueries({ queryKey: ['skus'] });
      qc.invalidateQueries({ queryKey: ['journal-all-lines'] });
      qc.invalidateQueries({ queryKey: ['journal-entries'] });
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['admin-payables'] });
      qc.invalidateQueries({ queryKey: ['profit-and-loss'] });

      onSuccess();
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (!lpo) return null;

  // The review of what goes into stock, and what still stands in the way of saving.
  const activeReview = lines.filter(l => l.qty_receiving > 0).map(line => ({ line, check: checkLine(line) }));
  const needsFactor = activeReview.some(r => r.check.needsFactor);
  const unacknowledged = activeReview.filter(r => r.check.unusual && !acknowledged[r.line.lpo_item_id]).length;
  const blocked = needsFactor || unacknowledged > 0;
  const blockedReason = needsFactor
    ? 'Enter the missing unit conversion first.'
    : `Tick the ${unacknowledged === 1 ? 'line' : `${unacknowledged} lines`} above ${UNUSUAL_RECEIPT_FACTOR} times the usual delivery first, or correct ${unacknowledged === 1 ? 'it' : 'them'}.`;

  const hasPriceVariance = lines.some(l => l.unit_price !== l.lpo_unit_price && l.qty_receiving > 0);
  const lpoTotal = lines.reduce((s, l) => s + l.qty_receiving * l.lpo_unit_price, 0);
  const variance = totalReceiving - lpoTotal;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl p-0 sm:p-0 gap-0 flex flex-col max-h-[90svh] overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-600 to-teal-600 p-5 shrink-0 rounded-t-lg">
          <DialogHeader>
            <DialogTitle className="text-white text-xl flex items-center gap-2">
              <PackageCheck className="h-5 w-5" />
              Receive goods
            </DialogTitle>
          </DialogHeader>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-white/80 text-sm">
            <span className="font-mono font-semibold text-white">{lpo.lpo_number}</span>
            <span>·</span>
            <span>{lpo.supplier_name}</span>
            <span className="ml-auto font-semibold text-white">LPO: {formatNairaCompact(lpo.total_amount)}</span>
          </div>
        </div>

        <ScrollArea className="flex-1 min-h-0">
          <form id="receive-form" onSubmit={handleSubmit}>
            <div className="p-5 space-y-5">

              {/* Receipt Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Received date <span className="text-destructive">*</span></Label>
                  <DateInput
                    
                    value={receivedDate}
                    onChange={e => setReceivedDate(e.target.value)}
                    required
                  />
                </div>
              </div>

              <Separator />

              {/* Line Items */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                    Items to receive
                  </h3>
                  <p className="text-xs text-muted-foreground">
Quantities and prices are in the unit ordered. Stock is added in the item’s stock unit.
                  </p>
                </div>

                <div className="rounded-lg border border-border/50 overflow-hidden">
                  {/* Column headers */}
                  <div className="grid grid-cols-[1fr_56px_56px_100px_88px_88px] gap-2 bg-muted/60 px-3 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    <span>Item</span>
                    <span className="text-right">Ordered</span>
                    <span className="text-right">Prev.</span>
                    <span className="text-right">Unit price (₦)</span>
                    <span className="text-right">Qty</span>
                    <span className="text-right">Value</span>
                  </div>

                  {lines.map((line, idx) => {
                    const priceUp   = line.unit_price > line.lpo_unit_price;
                    const priceDown = line.unit_price < line.lpo_unit_price;
                    const disabled  = line.max_receivable === 0;

                    return (
                      <div
                        key={line.lpo_item_id}
                        className={`grid grid-cols-[1fr_56px_56px_100px_88px_88px] gap-2 px-3 py-2.5 items-center text-sm border-t border-border/30 ${idx % 2 === 1 ? 'bg-muted/20' : ''} ${disabled ? 'opacity-50' : ''}`}
                      >
                        {/* Item name */}
                        <div>
                          <p className="font-medium leading-tight">{line.item_name}</p>
                          {(() => {
                            const c = conv(line);
                            if (!c.converts || !unitsReady) return <p className="text-xs text-muted-foreground">{line.unit_of_measure}</p>;
                            return (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                                <span>1 {c.unit} =</span>
                                <Input
                                  type="number" min="0" step="any" aria-label={`${c.stockUnit} in one ${c.unit} for this delivery`}
                                  className="h-6 w-16 px-1 text-xs"
                                  placeholder={String(c.itemFactor)}
                                  value={line.factor}
                                  onChange={e => patchLine(line.lpo_item_id, { factor: e.target.value })}
                                  disabled={disabled}
                                />
                                <span>{c.stockUnit}</span>
                                {line.qty_receiving > 0 && (
                                  <span className="font-medium text-foreground">
                                    · {fmtQty(line.qty_receiving)} {c.unit} = {fmtQty(line.qty_receiving * c.factor)} {c.stockUnit}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </div>

                        {/* Ordered */}
                        <div className="text-right text-muted-foreground text-xs">
                          {line.ordered_qty.toLocaleString()}
                        </div>

                        {/* Already received */}
                        <div className="text-right">
                          {line.already_received > 0 ? (
                            <Badge variant="outline" className="text-xs text-amber-700 border-amber-200 bg-amber-50 px-1">
                              {line.already_received.toLocaleString()}
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </div>

                        {/* Actual unit price — editable */}
                        <div className="space-y-0.5">
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            className="h-8 text-sm text-right"
                            value={line.unit_price}
                            onChange={e => setUnitPrice(line.lpo_item_id, e.target.value)}
                            disabled={disabled}
                          />
                          {/* Show variance from LPO price */}
                          {(priceUp || priceDown) && (
                            <p className={`flex items-center justify-end gap-0.5 text-xs font-medium ${priceUp ? 'text-red-500' : 'text-emerald-600'}`}>
                              {priceUp
                                ? <TrendingUp className="h-2.5 w-2.5" />
                                : <TrendingDown className="h-2.5 w-2.5" />}
                              LPO: ₦{line.lpo_unit_price.toLocaleString('en-NG', { minimumFractionDigits: 2 })}
                            </p>
                          )}
                        </div>

                        {/* Qty receiving */}
                        <div>
                          <Input
                            type="number"
                            min="0"
                            max={line.max_receivable}
                            step="any"
                            className="h-8 text-sm text-right"
                            value={line.qty_receiving}
                            onChange={e => setQty(line.lpo_item_id, e.target.value)}
                            disabled={disabled}
                          />
                        </div>

                        {/* Line value */}
                        <div className="text-right font-semibold text-emerald-700">
                          {formatNairaCompact(line.qty_receiving * line.unit_price)}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {lines.some(l => l.max_receivable === 0) && (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <AlertCircle className="h-3.5 w-3.5" />
                    Greyed items are fully received.
                  </p>
                )}
              </section>

              {/* Totals */}
              <div className="flex justify-end gap-3">
                {hasPriceVariance && (
                  <div className={`rounded-lg px-4 py-2 text-right border ${variance > 0 ? 'bg-red-50 border-red-100' : 'bg-emerald-50 border-emerald-100'}`}>
                    <p className="text-xs text-muted-foreground">Price variance</p>
                    <p className={`text-base font-bold ${variance > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                      {variance > 0 ? '+' : ''}{formatNairaCompact(variance)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">vs LPO prices</p>
                  </div>
                )}
                <div className="bg-emerald-50 border border-emerald-100 rounded-lg px-4 py-2 dark:bg-emerald-950/20 dark:border-emerald-900/30 text-right">
                  <p className="text-xs text-muted-foreground">Total receiving</p>
                  <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400">
                    {formatNairaCompact(totalReceiving)}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">Expense of this amount will be created</p>
                </div>
              </div>

              {/* What this receipt adds to stock, in stock units, to be confirmed */}
              {activeReview.length > 0 && (
                <section className="space-y-3 rounded-lg border border-border/60 p-4" aria-label="Going into stock">
                  <div>
                    <h3 className="text-sm font-semibold">Going into stock</h3>
                    <p className="text-xs text-muted-foreground">
                      Stock is kept in each item's stock unit. Check these quantities against what was delivered.
                    </p>
                  </div>
                  <ul className="divide-y rounded-md border">
                    {activeReview.map(({ line, check }) => (
                      <li key={line.lpo_item_id} className="space-y-1.5 px-3 py-2.5 text-sm">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="font-medium">{line.item_name}</span>
                          {!line.sku_id ? (
                            <span className="text-xs text-muted-foreground">Not a stock item. Nothing is added to stock.</span>
                          ) : check.needsFactor ? (
                            <span className="text-xs font-medium text-destructive">
                              Stocked in {check.stockUnit}. Enter how many {check.stockUnit} are in one {check.unit} on the line above.
                            </span>
                          ) : (
                            <span className="tabular-nums">
                              {check.converts && <span className="text-muted-foreground">{fmtQty(line.qty_receiving)} {check.unit} x {fmtQty(check.factor)} = </span>}
                              <span className="font-semibold">+{fmtQty(check.stockQty)} {check.stockUnit}</span>
                            </span>
                          )}
                        </div>
                        {check.unusual && (
                          <div className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                            <p className="flex items-start gap-1.5 font-medium">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              {fmtQty(check.stockQty)} {check.stockUnit} is {check.timesUsual} times the usual delivery of {fmtQty(check.usual ?? 0)} {check.stockUnit}.
                              Check the unit and the quantity.
                            </p>
                            <label className="mt-2 flex items-center gap-2">
                              <Checkbox
                                checked={!!acknowledged[line.lpo_item_id]}
                                onCheckedChange={(v) => setAcknowledged(a => ({ ...a, [line.lpo_item_id]: v === true }))}
                              />
                              <span>This quantity is right</span>
                            </label>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                  <label className={`flex items-start gap-2 text-sm ${blocked ? 'opacity-60' : ''}`}>
                    <Checkbox
                      className="mt-0.5"
                      checked={confirmed}
                      disabled={blocked}
                      onCheckedChange={(v) => setConfirmed(v === true)}
                    />
                    <span>
                      I have checked these quantities against the delivery
                      {blocked && <span className="block text-xs text-muted-foreground">{blockedReason}</span>}
                    </span>
                  </label>
                </section>
              )}

              <Separator />

              {/* Notes */}
              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Textarea
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Condition of goods, delivery notes, price change reason…"
                  rows={3}
                />
              </div>

            </div>
          </form>
        </ScrollArea>

        <DialogFooter className="p-4 border-t border-border shrink-0 flex gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            form="receive-form"
            type="submit"
            disabled={saving || totalReceiving === 0 || blocked || !confirmed}
            className="bg-emerald-600 hover:bg-emerald-700 text-white flex-1"
          >
            <PackageCheck className="h-4 w-4 mr-2" />
            {saving ? 'Recording…' : !confirmed && totalReceiving > 0 ? 'Confirm the quantities to save' : 'Confirm Receipt'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
