import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Wallet } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { EmptyState, FilterChips, StatTile } from '@/components/shell/ui';
import { PhoneSummary } from '@/components/shell/phone';
import { formatNairaCompact } from '@/lib/currency';
import { periodRange, type PeriodKey } from '@/lib/dates';
import { fmtQty } from '@/lib/production';
import { loadYajiFinance, rollUp, totalOf, type YajiTotals } from '@/lib/yaji';

type Period = Extract<PeriodKey, 'current-month' | 'last-month' | 'current-quarter' | 'current-year'>;

const PERIODS: { value: Period; label: string }[] = [
  { value: 'current-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'current-quarter', label: 'This quarter' },
  { value: 'current-year', label: 'This year' },
];

const monthLabel = (m: string) =>
  new Date(`${m.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** What Yaji cost to make, what it sold for and what was left. */
export default function YajiFinance({ nameOfItem, stockValue }: {
  nameOfItem: (id: string) => string;
  /** Raw materials and bottles on hand now, at cost. */
  stockValue: { materials: number; bottles: number };
}) {
  const [period, setPeriod] = useState<Period>('current-month');
  const range = periodRange(period);
  const { data = [], isLoading, error } = useQuery({
    queryKey: ['production', 'yaji', 'finance', range.start, range.end],
    queryFn: () => loadYajiFinance(range.start, range.end),
  });

  const total = useMemo(() => totalOf(data), [data]);
  const byProduct = useMemo(() => rollUp(data, 'product_id'), [data]);
  const byMonth = useMemo(() => rollUp(data, 'month'), [data]);

  const columns = (header: string, label: (key: string) => string): ResponsiveColumn<YajiTotals>[] => [
    { key: 'name', header, primary: true, cell: (t) => <span className="font-semibold">{label(t.key)}</span> },
    { key: 'made', header: 'Produced', align: 'right', cell: (t) => `${fmtQty(t.produced)} made` },
    { key: 'pcost', header: 'Production cost', align: 'right', cell: (t) => formatNairaCompact(t.productionCost) },
    { key: 'sold', header: 'Sold', align: 'right', cell: (t) => fmtQty(t.sold) },
    { key: 'rev', header: 'Sales', align: 'right', cell: (t) => formatNairaCompact(t.revenue) },
    { key: 'cos', header: 'Cost of sales', align: 'right', cell: (t) => formatNairaCompact(t.costOfSales) },
    { key: 'lost', header: 'Losses', align: 'right', cell: (t) => formatNairaCompact(t.losses) },
    {
      key: 'profit', header: 'Profit', align: 'right',
      cell: (t) => (
        <span className={t.profit < 0 ? 'font-semibold text-destructive' : 'font-semibold'}>
          {formatNairaCompact(t.profit)}{t.margin !== null && <span className="font-normal text-muted-foreground"> · {t.margin}%</span>}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <FilterChips<Period> label="Period" value={period} onChange={setPeriod} options={PERIODS} />
      {error ? (
        <EmptyState icon={Wallet} tone="neutral" title="Could not load the figures" body={(error as Error).message} />
      ) : (<>
        {/* One line on a phone, which opens to the tiles. */}
        <PhoneSummary figures={[
          { label: 'Sales', value: isLoading ? '…' : formatNairaCompact(total.revenue) },
          { label: 'Profit', value: isLoading ? '…' : formatNairaCompact(total.profit), alert: !isLoading && total.profit < 0 },
        ]}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Sales" loading={isLoading} money={total.revenue} sub={`${fmtQty(total.sold)} bottles, before VAT`} />
          <StatTile label="Profit" loading={isLoading} money={total.profit}
            sub={total.margin !== null ? `${total.margin}% of sales` : 'No sales in this period'} />
          <StatTile label="Production cost" loading={isLoading} money={total.productionCost} sub={`${fmtQty(total.produced)} bottles made`} />
          <StatTile label="Stock value now" money={stockValue.materials + stockValue.bottles}
            sub={`${formatNairaCompact(stockValue.bottles)} bottles, ${formatNairaCompact(stockValue.materials)} materials`} />
        </div>
        </PhoneSummary>
        {isLoading ? <Skeleton className="h-48 w-full" /> : data.length === 0 ? (
          <EmptyState icon={Wallet} tone="neutral" title="Nothing in this period" body="Approved batches and issued invoices appear here." />
        ) : (<>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">By product</h2>
            <ResponsiveTable columns={columns('Product', nameOfItem)} data={byProduct} rowKey={(t) => t.key} />
          </section>
          {byMonth.length > 1 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">By month</h2>
              <ResponsiveTable columns={columns('Month', monthLabel)} data={byMonth} rowKey={(t) => t.key} />
            </section>
          )}
        </>)}
        <p className="text-xs text-muted-foreground">
          Profit is sales less the cost of the bottles sold and of those written off. Credit notes are not taken off sales here,
          because they are raised against a whole invoice; the ledger has them.
        </p>
      </>)}
    </div>
  );
}
