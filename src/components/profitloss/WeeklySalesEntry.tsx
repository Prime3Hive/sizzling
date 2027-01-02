import { DateInput } from '@/components/ui/date-input';
import React, { useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Plus, Pencil, Trash2, Search, X } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { formatNairaCompact } from '@/lib/currency';
import { format, endOfWeek, eachWeekOfInterval, startOfMonth, endOfMonth } from 'date-fns';
import { MONTHS } from '@/lib/expenseConstants';

interface Sale {
  id: string;
  sale_date: string;
  sale_number: string;
  sale_type: string | null;
  total_amount: number;
  vat_amount?: number;
  payment_method?: string | null;
  customer_name: string | null;
  notes: string | null;
  status: string;
}

// Standard VAT rate (VAT Act, Finance Act 2019). Takings entered VAT-inclusive
// are split: vat = total × RATE / (100 + RATE), so revenue is credited net.
const VAT_RATE = 7.5;
const vatFromInclusive = (total: number) =>
  Math.round(((total * VAT_RATE) / (100 + VAT_RATE)) * 100) / 100;

interface WeeklySalesEntryProps {
  sales: Sale[];
  selectedYear: string;
  onSaleAdded: () => void;
}

const WeeklySalesEntry = ({ sales, selectedYear, onSaleAdded }: WeeklySalesEntryProps) => {
  const { user } = useAuth();
  const { toast } = useToast();
  const currentMonth = new Date().getMonth();
  const [selectedMonth, setSelectedMonth] = useState(currentMonth.toString());
  const [showDialog, setShowDialog] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [editSale, setEditSale] = useState<Sale | null>(null);
  const [search, setSearch] = useState('');

  const monthIndex = parseInt(selectedMonth);
  const yearNum = parseInt(selectedYear);

  const monthStart = startOfMonth(new Date(yearNum, monthIndex));
  const monthEnd = endOfMonth(new Date(yearNum, monthIndex));

  const monthSales = useMemo(
    () => sales.filter(s => {
      const d = new Date(s.sale_date);
      return d.getMonth() === monthIndex && d.getFullYear() === yearNum;
    }),
    [sales, monthIndex, yearNum],
  );

  const filteredSales = useMemo(() => {
    if (!search.trim()) return monthSales;
    const q = search.toLowerCase();
    return monthSales.filter(s =>
      (s.customer_name || '').toLowerCase().includes(q) ||
      (s.sale_number || '').toLowerCase().includes(q) ||
      (s.notes || '').toLowerCase().includes(q) ||
      (s.sale_type || 'daily').toLowerCase().includes(q),
    );
  }, [monthSales, search]);

  const weeks = eachWeekOfInterval({ start: monthStart, end: monthEnd }, { weekStartsOn: 1 });
  const weeklyData = weeks.map((weekStart, idx) => {
    const wEnd = endOfWeek(weekStart, { weekStartsOn: 1 });
    const weekSales = monthSales.filter(s => {
      const d = new Date(s.sale_date);
      return d >= weekStart && d <= wEnd;
    });
    const shopSales = weekSales.filter(s => (s.sale_type || 'daily') === 'daily').reduce((sum, s) => sum + Number(s.total_amount), 0);
    const eventSales = weekSales.filter(s => s.sale_type === 'event').reduce((sum, s) => sum + Number(s.total_amount), 0);
    return { weekNum: idx + 1, start: weekStart, end: wEnd, shopSales, eventSales, total: shopSales + eventSales, entries: weekSales };
  });

  const monthTotalShop = weeklyData.reduce((s, w) => s + w.shopSales, 0);
  const monthTotalEvent = weeklyData.reduce((s, w) => s + w.eventSales, 0);
  const monthTotal = monthTotalShop + monthTotalEvent;

  const generateSaleNumber = () => {
    const uniqueId = crypto.randomUUID().slice(0, 8).toUpperCase();
    return `WS-${format(new Date(), 'yyyyMMdd')}-${uniqueId}`;
  };

  const handleAddSale = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user) return;
    setIsSubmitting(true);
    const formData = new FormData(e.currentTarget);
    try {
      const total = parseFloat(formData.get('total_amount') as string);
      const vatInclusive = formData.get('vat_inclusive') === 'on';
      const { error } = await supabase.from('sales').insert({
        user_id: user.id,
        created_by: user.id,
        sale_number: generateSaleNumber(),
        sale_date: formData.get('sale_date') as string,
        sale_type: formData.get('sale_type') as string,
        total_amount: total,
        vat_amount: vatInclusive ? vatFromInclusive(total) : 0,
        // How the money came in. "credit" means it is still owed.
        payment_method: (formData.get('payment_method') as string) || 'cash',
        customer_name: (formData.get('customer_name') as string) || null,
        notes: (formData.get('notes') as string) || null,
        status: 'completed',
      });
      if (error) throw error;
      toast({ title: 'Success', description: 'Sales entry recorded' });
      setShowDialog(false);
      onSaleAdded();
    } catch (error: any) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditSale = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editSale) return;
    setIsSubmitting(true);
    const formData = new FormData(e.currentTarget);
    try {
      const total = parseFloat(formData.get('total_amount') as string);
      const vatInclusive = formData.get('vat_inclusive') === 'on';
      const { error } = await supabase.from('sales').update({
        sale_date: formData.get('sale_date') as string,
        sale_type: formData.get('sale_type') as string,
        total_amount: total,
        vat_amount: vatInclusive ? vatFromInclusive(total) : 0,
        payment_method: (formData.get('payment_method') as string) || 'cash',
        customer_name: (formData.get('customer_name') as string) || null,
        notes: (formData.get('notes') as string) || null,
      }).eq('id', editSale.id);
      if (error) throw error;
      toast({ title: 'Updated', description: 'Sales entry updated' });
      setEditSale(null);
      onSaleAdded();
    } catch (error: any) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Posted revenue is cancelled, not deleted: the entry stays and its journal
  // is reversed. Deleting it would remove income the books have already
  // recognised, with nothing left to show it ever existed.
  const handleDeleteSale = async (id: string) => {
    try {
      const reason = window.prompt('Why is this sales entry being cancelled?')?.trim();
      if (!reason) {
        toast({ title: 'A cancellation needs a reason', description: 'Nothing was changed.', variant: 'destructive' });
        return;
      }
      const { error } = await supabase
        .from('sales')
        .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancellation_reason: reason })
        .eq('id', id);
      if (error) throw error;
      toast({ title: 'Cancelled', description: 'Sales entry cancelled and its posting reversed' });
      onSaleAdded();
    } catch (error: any) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    }
  };

  const SaleForm = ({
    onSubmit,
    defaults,
    title,
  }: {
    onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
    defaults?: Sale;
    title: string;
  }) => (
    <form onSubmit={onSubmit}>
      <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
      <div className="grid gap-4 py-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="grid gap-2">
            <Label>Date / week ending</Label>
            <DateInput
              name="sale_date"
              
              defaultValue={defaults?.sale_date || format(new Date(), 'yyyy-MM-dd')}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label>Sales type</Label>
            <Select name="sale_type" defaultValue={defaults?.sale_type || 'daily'}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">Shop sales</SelectItem>
                <SelectItem value="event">Event sales</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid gap-2">
          <Label>How was it paid?</Label>
          <Select name="payment_method" defaultValue={(defaults?.payment_method || 'cash').toLowerCase()}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="cash">Cash</SelectItem>
              <SelectItem value="transfer">Bank transfer</SelectItem>
              <SelectItem value="pos">POS / card</SelectItem>
              <SelectItem value="credit">On credit (not paid yet)</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Cash, transfer and POS show under Payments as money received. On credit shows as owed.
          </p>
        </div>
        <div className="grid gap-2">
          <Label>Total amount (₦)</Label>
          <Input
            name="total_amount"
            type="number"
            step="0.01"
            min="0"
            required
            defaultValue={defaults?.total_amount || ''}
            placeholder="e.g. 500000"
          />
        </div>
        <label className="flex items-start gap-2 rounded-md border border-dashed p-3 text-sm cursor-pointer">
          <input
            type="checkbox"
            name="vat_inclusive"
            className="mt-0.5"
            defaultChecked={Number(defaults?.vat_amount ?? 0) > 0}
          />
          <span>
            Takings include {VAT_RATE}% VAT
            <span className="block text-xs text-muted-foreground mt-0.5">
              The VAT portion is split out to VAT Payable and revenue is recorded net. Leave
              unchecked if these takings are VAT-exempt (e.g. basic food items).
            </span>
          </span>
        </label>
        <div className="grid gap-2">
          <Label>Description / label</Label>
          <Input
            name="customer_name"
            defaultValue={defaults?.customer_name || ''}
            placeholder="e.g. Week 1 Shop Sales"
          />
        </div>
        <div className="grid gap-2">
          <Label>Notes (optional)</Label>
          <Textarea name="notes" defaultValue={defaults?.notes || ''} placeholder="Additional details..." />
        </div>
      </div>
      <DialogFooter>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving...' : 'Save entry'}
        </Button>
      </DialogFooter>
    </form>
  );

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h3 className="text-lg font-semibold">Weekly sales</h3>
          <p className="text-sm text-muted-foreground">{MONTHS[monthIndex]} {selectedYear}</p>
        </div>
        <div className="ml-auto flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="Search entries..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-8 h-9 w-44 text-sm"
            />
          </div>
          {search && (
            <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => setSearch('')}>
              <X className="h-4 w-4" />
            </Button>
          )}
          <Select value={selectedMonth} onValueChange={setSelectedMonth}>
            <SelectTrigger className="w-36 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MONTHS.map((m, i) => (
                <SelectItem key={i} value={i.toString()}>{m}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Dialog open={showDialog} onOpenChange={setShowDialog}>
            <DialogTrigger asChild>
              <Button size="sm" className="gap-1">
                <Plus className="h-4 w-4" />Add entry
              </Button>
            </DialogTrigger>
            <DialogContent>
              <SaleForm onSubmit={handleAddSale} title="Record weekly sales" />
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Weekly summary */}
      <Card className="border-border/50">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Weekly breakdown</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Week</TableHead>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Shop sales</TableHead>
                <TableHead className="text-right">Event sales</TableHead>
                <TableHead className="text-right font-semibold">Total</TableHead>
                <TableHead className="text-right">Entries</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {weeklyData.map(w => (
                <TableRow key={w.weekNum} className="hover:bg-muted/20">
                  <TableCell className="font-medium">Week {w.weekNum}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {format(w.start, 'd MMM')} – {format(w.end, 'd MMM')}
                  </TableCell>
                  <TableCell className="text-right">{formatNairaCompact(w.shopSales)}</TableCell>
                  <TableCell className="text-right">{formatNairaCompact(w.eventSales)}</TableCell>
                  <TableCell className="text-right font-semibold">{formatNairaCompact(w.total)}</TableCell>
                  <TableCell className="text-right">
                    <Badge variant="outline">{w.entries.length}</Badge>
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="border-t-2 font-bold bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={2}>MONTHLY TOTAL</TableCell>
                <TableCell className="text-right">{formatNairaCompact(monthTotalShop)}</TableCell>
                <TableCell className="text-right">{formatNairaCompact(monthTotalEvent)}</TableCell>
                <TableCell className="text-right">{formatNairaCompact(monthTotal)}</TableCell>
                <TableCell className="text-right">
                  <Badge variant="outline">{monthSales.length}</Badge>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* All entries with search */}
      {monthSales.length > 0 && (
        <Card className="border-border/50">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">All sales entries</CardTitle>
              {search && (
                <p className="text-xs text-muted-foreground">
                  {filteredSales.length} of {monthSales.length} entries
                </p>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {filteredSales.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                No entries matching <span className="font-medium">"{search}"</span>
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Reference</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSales
                    .sort((a, b) => new Date(a.sale_date).getTime() - new Date(b.sale_date).getTime())
                    .map(s => (
                      <TableRow key={s.id} className="hover:bg-muted/20">
                        <TableCell className="text-sm">{format(new Date(s.sale_date), 'd MMM yyyy')}</TableCell>
                        <TableCell className="text-sm text-muted-foreground font-mono text-xs">{s.sale_number}</TableCell>
                        <TableCell className="text-sm">{s.customer_name || '—'}</TableCell>
                        <TableCell>
                          <Badge
                            variant={(s.sale_type || 'daily') === 'daily' ? 'default' : 'secondary'}
                            className="text-xs"
                          >
                            {(s.sale_type || 'daily') === 'daily' ? 'Shop' : 'Event'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-medium">
                          {formatNairaCompact(Number(s.total_amount))}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setEditSale(s)}>
                              <Pencil className="h-3 w-3" />
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive">
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Cancel sales entry?</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    This will cancel "{s.customer_name || s.sale_number}" for{' '}
                                    {formatNairaCompact(Number(s.total_amount))}.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction
                                    onClick={() => handleDeleteSale(s.id)}
                                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                  >
                                    Delete
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Edit dialog */}
      <Dialog open={!!editSale} onOpenChange={open => { if (!open) setEditSale(null); }}>
        <DialogContent>
          {editSale && (
            <SaleForm
              onSubmit={handleEditSale}
              defaults={editSale}
              title={`Edit — ${editSale.customer_name || editSale.sale_number}`}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WeeklySalesEntry;
