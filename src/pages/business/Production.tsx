import { useDeferredValue, useMemo, useState } from 'react';
import { format } from 'date-fns';
import {
  Boxes, ChefHat, Factory, Layers, Pencil, Plus, Search, Settings2,
} from 'lucide-react';
import { useRoles } from '@/hooks/useRoles';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { useNewParam } from '@/hooks/useNewParam';
import { useProductionData, type Lot, type ProdItem, type Run } from '@/hooks/useProductionData';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { TablePagination } from '@/components/ui/table-pagination';
import { usePagination } from '@/hooks/usePagination';
import {
  EmptyState, FilterChips, PageHeader, StatTile, StatusPill,
} from '@/components/shell/ui';
import { PhoneSummary } from '@/components/shell/phone';
import { formatNairaCompact } from '@/lib/currency';
import {
  ITEM_CLASS_LABEL, RUN_STATUS_LABEL, batchCost, daysToExpiry, describeInPacks, fmtQty, isProduced, packCosts,
} from '@/lib/production';
import { RUN_TONE } from '@/components/production/runTone';
import { formatDate } from '@/lib/dates';
import RecordProductionSheet from '@/components/production/RecordProductionSheet';
import RecipeSheet from '@/components/production/RecipeSheet';
import ItemSetupSheet from '@/components/production/ItemSetupSheet';
import RunPanel from '@/components/production/RunPanel';
import LotActionDialog from '@/components/production/LotActionDialog';
import ExpiryPill from '@/components/production/ExpiryPill';

export default function Production() {
  const { hasPermission, isAdmin } = useRoles();
  const { user } = useAuth();
  const { toast } = useToast();
  const canRecord = hasPermission('production', 'create');
  const canApprove = hasPermission('production', 'update');
  const canEditItems = canApprove || hasPermission('inventory', 'update');
  const canMoveStock = hasPermission('inventory', 'create');

  const data = useProductionData();
  const { items, recipes, runs, lots, warehouses, itemById, lotById, nameOf, refresh, isLoading } = data;

  const wantsNew = useNewParam((kind) => { if (kind === '1' && canRecord) openRecord(null); });
  const [tab, setTab] = useState('runs');
  const [recordOpen, setRecordOpen] = useState(wantsNew === '1' && canRecord);
  const [recordRecipe, setRecordRecipe] = useState<string | null>(null);
  const [editRun, setEditRun] = useState<Run | null>(null);
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<string | null>(null);
  const [itemOpen, setItemOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ProdItem | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [lotAction, setLotAction] = useState<Lot | null>(null);

  const [runFilter, setRunFilter] = useState<'submitted' | 'approved' | 'other' | 'all'>('all');
  const [itemFilter, setItemFilter] = useState<'produced' | 'raw' | 'all'>('produced');
  const [itemSearch, setItemSearch] = useState('');

  // Derived lists are memoised so typing in a form or opening a panel doesn't
  // re-filter a few hundred runs and items on every keystroke.
  const summary = useMemo(() => {
    const monthStart = format(new Date(), 'yyyy-MM-01');
    const activeLots = lots.filter((l) => l.status === 'active' && l.qty_remaining > 0);
    const closed = ['rejected', 'cancelled', 'reversed'];
    return {
      pending: runs.filter((r) => r.status === 'submitted'),
      approvedThisMonth: runs.filter((r) => r.status === 'approved' && r.production_date >= monthStart),
      approvedCount: runs.filter((r) => r.status === 'approved').length,
      closedCount: runs.filter((r) => closed.includes(r.status)).length,
      activeLots,
      expiringSoon: activeLots.filter((l) => { const d = daysToExpiry(l.expires_on); return d !== null && d <= 3; }),
      lotsShown: lots.filter((l) => l.status === 'pending' || l.qty_remaining > 0),
      producedCount: items.filter((i) => isProduced(i.item_class)).length,
    };
  }, [runs, lots, items]);
  const { pending, approvedThisMonth, activeLots, expiringSoon } = summary;

  const shownRuns = useMemo(() => runs.filter((r) =>
    runFilter === 'all' ? true
      : runFilter === 'other' ? ['rejected', 'cancelled', 'reversed'].includes(r.status)
        : r.status === runFilter), [runs, runFilter]);

  const search = useDeferredValue(itemSearch.trim().toLowerCase());
  const shownItems = useMemo(() => items.filter((i) =>
    (itemFilter === 'all' || (itemFilter === 'produced') === isProduced(i.item_class))
    && (!search || i.name.toLowerCase().includes(search))), [items, itemFilter, search]);

  const runPages = usePagination(shownRuns, 25);
  const lotPages = usePagination(summary.lotsShown, 25);
  const itemPages = usePagination(shownItems, 25);

  const run = runs.find((r) => r.id === runId) ?? null;

  const openRecord = (recipeId: string | null) => { setEditRun(null); setRecordRecipe(recipeId); setRecordOpen(true); };

  // ── Columns ──────────────────────────────────────────────────────────────

  const runColumns: ResponsiveColumn<Run>[] = [
    {
      key: 'what', header: 'Production', primary: true,
      cell: (r) => (
        <div className="min-w-0">
          <div className="truncate font-semibold">{itemById.get(r.output_product_id)?.name ?? 'Item'}</div>
          <div className="text-xs text-muted-foreground">{r.run_number} · {nameOf(r.recorded_by)}</div>
        </div>
      ),
    },
    { key: 'date', header: 'Date', cell: (r) => formatDate(r.production_date) },
    {
      key: 'qty', header: 'Quantity', align: 'right',
      cell: (r) => {
        const it = itemById.get(r.output_product_id);
        return it ? describeInPacks(r.output_qty, it.units) : fmtQty(r.output_qty);
      },
    },
    { key: 'lot', header: 'Lot', cell: (r) => <span className="font-mono text-xs">{r.lot_id ? lotById.get(r.lot_id)?.lot_number ?? '—' : '—'}</span>, hideOnMobile: true },
    {
      key: 'cost', header: 'Cost / unit', align: 'right', hideOnMobile: true,
      cell: (r) => {
        const it = itemById.get(r.output_product_id);
        return r.unit_cost != null ? `${formatNairaCompact(Number(r.unit_cost))}/${it?.uom ?? 'unit'}` : '—';
      },
    },
    {
      key: 'status', header: 'Status', mobileFooter: true,
      cell: (r) => <StatusPill tone={RUN_TONE[r.status]} label={RUN_STATUS_LABEL[r.status]} />,
    },
  ];

  const lotColumns: ResponsiveColumn<Lot>[] = [
    {
      key: 'lot', header: 'Lot', primary: true,
      cell: (l) => (
        <div className="min-w-0">
          <div className="font-mono text-sm font-semibold">{l.lot_number}</div>
          <div className="truncate text-xs text-muted-foreground">{itemById.get(l.product_id)?.name ?? 'Item'}</div>
        </div>
      ),
    },
    { key: 'made', header: 'Made', cell: (l) => formatDate(l.produced_on) },
    { key: 'exp', header: 'Expiry', cell: (l) => <ExpiryPill lot={l} /> },
    {
      key: 'left', header: 'Remaining', align: 'right',
      cell: (l) => {
        const it = itemById.get(l.product_id);
        return (
          <span className="tabular-nums">
            {it ? describeInPacks(l.qty_remaining, it.units) : fmtQty(l.qty_remaining)}
            <span className="text-muted-foreground"> of {fmtQty(l.qty_produced)}</span>
          </span>
        );
      },
    },
    {
      key: 'value', header: 'Value', align: 'right', hideOnMobile: true,
      cell: (l) => formatNairaCompact(l.qty_remaining * Number(l.unit_cost ?? 0)),
    },
    {
      key: 'act', header: '', align: 'right', mobileFooter: true,
      cell: (l) => canMoveStock && l.status === 'active' && l.qty_remaining > 0 ? (
        <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setLotAction(l); }}>Use / write off</Button>
      ) : l.status === 'pending' ? <StatusPill tone="pending" label="Awaiting approval" /> : null,
    },
  ];

  const itemColumns: ResponsiveColumn<ProdItem>[] = [
    {
      key: 'name', header: 'Item', primary: true,
      cell: (i) => (
        <div className="min-w-0">
          <div className="truncate font-semibold">{i.name}</div>
          <div className="text-xs text-muted-foreground">{ITEM_CLASS_LABEL[i.item_class]}</div>
        </div>
      ),
    },
    {
      key: 'units', header: 'Units',
      cell: (i) => i.units.map((u) => (u.factor === 1 ? u.name : `${u.name} = ${fmtQty(u.factor)} ${i.uom}`)).join(' · '),
    },
    { key: 'stock', header: 'On hand', align: 'right', cell: (i) => describeInPacks(i.stock, i.units) },
    {
      key: 'cost', header: 'Cost', align: 'right', hideOnMobile: true,
      cell: (i) => (i.cost > 0
        ? packCosts(i.cost, i.units).map((p) => `${formatNairaCompact(p.cost)}/${p.name}`).join(' · ')
        : '—'),
    },
    {
      key: 'lot', header: 'Lots', hideOnMobile: true,
      cell: (i) => (isProduced(i.item_class)
        ? `${i.lot_code ?? 'auto'}${i.shelf_life_days ? ` · ${i.shelf_life_days}d shelf life` : ''}`
        : '—'),
    },
    {
      key: 'act', header: '', align: 'right', mobileFooter: true,
      cell: (i) => canEditItems ? (
        <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditingItem(i); setItemOpen(true); }}>
          <Settings2 className="mr-1.5 h-4 w-4" />Set up
        </Button>
      ) : null,
    },
  ];

  return (
    <div className="space-y-6 max-md:space-y-3">
      <PageHeader
        title="Production"
        description="Batches made in-house: what went in, what came out, and what each unit cost."
        actions={<>
          {canApprove && (
            <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => { setEditingRecipe(null); setRecipeOpen(true); }}>
              <ChefHat className="mr-2 h-4 w-4" />New recipe
            </Button>
          )}
          {canRecord && (
            <Button className="flex-1 sm:flex-none" onClick={() => openRecord(null)}>
              <Plus className="mr-2 h-4 w-4" />Record production
            </Button>
          )}
        </>}
      />

      {/* The figures. One line on a phone, which opens to the tiles. */}
      <PhoneSummary figures={[
        { label: 'Pending', value: isLoading ? '…' : String(pending.length) },
        { label: 'Produced', value: isLoading ? '…' : formatNairaCompact(approvedThisMonth.reduce((s, r) => s + Number(r.total_cost ?? 0), 0)) },
        ...(expiringSoon.length > 0 ? [{ label: 'Expiring', value: String(expiringSoon.length), alert: true }] : []),
      ]}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Waiting for approval" loading={isLoading} value={pending.length}
          sub={canApprove ? 'Open one to approve it' : 'Stock moves once approved'} />
        <StatTile label="Produced this month" loading={isLoading} value={formatNairaCompact(approvedThisMonth.reduce((s, r) => s + Number(r.total_cost ?? 0), 0))}
          sub={`${approvedThisMonth.length} batch${approvedThisMonth.length === 1 ? '' : 'es'} approved`} />
        <StatTile label="Lots in stock" loading={isLoading} value={activeLots.length}
          sub={formatNairaCompact(activeLots.reduce((s, l) => s + l.qty_remaining * Number(l.unit_cost ?? 0), 0))} />
        <StatTile label="Expiring within 3 days" loading={isLoading} value={expiringSoon.length}
          sub={<span className="block truncate">{expiringSoon.length ? expiringSoon.slice(0, 2).map((l) => l.lot_number).join(', ') : 'Nothing close to expiry'}</span>} />
      </div>
      </PhoneSummary>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="runs" className="gap-1.5"><Factory className="h-4 w-4" />Runs</TabsTrigger>
          <TabsTrigger value="recipes" className="gap-1.5"><ChefHat className="h-4 w-4" />Recipes</TabsTrigger>
          <TabsTrigger value="lots" className="gap-1.5"><Layers className="h-4 w-4" />Lots</TabsTrigger>
          <TabsTrigger value="items" className="gap-1.5"><Boxes className="h-4 w-4" />Items</TabsTrigger>
        </TabsList>

        {/* ── Runs ── */}
        <TabsContent value="runs" className="space-y-4">
          <FilterChips<typeof runFilter> label="Filter runs" value={runFilter} onChange={setRunFilter} options={[
            { value: 'all', label: 'All', count: runs.length },
            { value: 'submitted', label: 'Pending', count: pending.length },
            { value: 'approved', label: 'Approved', count: summary.approvedCount },
            { value: 'other', label: 'Rejected / reversed', count: summary.closedCount },
          ]} />
          {isLoading ? <Skeleton className="h-64 w-full" /> : (
            <ResponsiveTable
              columns={runColumns} data={runPages.pageData} rowKey={(r) => r.id} onRowClick={(r) => setRunId(r.id)}
              // A phone row is two lines: what was made and how much, then who,
              // when and the status. The run number, lot and cost are on the run.
              mobileTitle={(r) => itemById.get(r.output_product_id)?.name ?? 'Item'}
              mobileSubtitle={(r) => <>{nameOf(r.recorded_by)} · {formatDate(r.production_date)}</>}
              mobileCompact={(r) => <StatusPill tone={RUN_TONE[r.status]} label={RUN_STATUS_LABEL[r.status]} />}
              emptyState={
                <EmptyState icon={Factory} tone="neutral" title="No production recorded"
                  body={canRecord ? 'Record a batch and it will appear here for approval.' : 'Batches appear here once someone records them.'}
                  action={canRecord ? <Button onClick={() => openRecord(null)}><Plus className="mr-2 h-4 w-4" />Record production</Button> : undefined} />
              }
            />
          )}
          <TablePagination page={runPages.page} pageCount={runPages.pageCount} total={runPages.total} pageSize={runPages.pageSize} onPageChange={runPages.setPage} />
        </TabsContent>

        {/* ── Recipes ── */}
        <TabsContent value="recipes">
          {recipes.length === 0 ? (
            <EmptyState icon={ChefHat} tone="neutral" title="No recipes yet"
              body="A recipe lists what goes into one batch, so recording production is a matter of entering the batches made."
              action={canApprove ? <Button onClick={() => { setEditingRecipe(null); setRecipeOpen(true); }}><Plus className="mr-2 h-4 w-4" />New recipe</Button> : undefined} />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {recipes.map((r) => {
                const out = itemById.get(r.output_product_id);
                const cost = batchCost(
                  r.recipe_lines.map((l) => ({ actual: l.quantity * l.factor, unitCost: itemById.get(l.product_id)?.cost ?? 0 })),
                  r.recipe_costs.map((c) => c.amount),
                  r.batch_yield,
                );
                return (
                  <div key={r.id} className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{r.name}</div>
                        <div className="text-xs text-muted-foreground">
                          Makes {fmtQty(r.batch_yield / r.yield_factor)} {r.yield_unit || out?.uom} of {out?.name ?? 'item'}
                        </div>
                      </div>
                      {!r.is_active && <StatusPill tone="neutral" label="Not in use" />}
                    </div>
                    <ul className="space-y-0.5 text-sm">
                      {r.recipe_lines.slice(0, 5).map((l) => (
                        <li key={l.id} className="flex justify-between gap-2">
                          <span className="truncate">{itemById.get(l.product_id)?.name ?? 'Item'}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{fmtQty(l.quantity)} {l.unit_name}</span>
                        </li>
                      ))}
                      {r.recipe_lines.length > 5 && <li className="text-xs text-muted-foreground">+ {r.recipe_lines.length - 5} more</li>}
                    </ul>
                    <div className="mt-auto rounded-xl bg-muted/60 px-3 py-2 text-sm">
                      <span className="text-muted-foreground">Today: </span>
                      <b className="tabular-nums">{formatNairaCompact(cost.total)}</b>
                      <span className="text-muted-foreground"> a batch</span>
                      {out && cost.perUnit > 0 && (
                        <div className="text-xs text-muted-foreground">
                          {packCosts(cost.perUnit, out.units).map((p) => `${formatNairaCompact(p.cost)}/${p.name}`).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      {canRecord && r.is_active && (
                        <Button size="sm" className="flex-1" onClick={() => openRecord(r.id)}>
                          <Factory className="mr-1.5 h-4 w-4" />Produce
                        </Button>
                      )}
                      {canApprove && (
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => { setEditingRecipe(r.id); setRecipeOpen(true); }}>
                          <Pencil className="mr-1.5 h-4 w-4" />Edit
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ── Lots ── */}
        <TabsContent value="lots" className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Usage, sales and write-offs take from the lot that expires first, unless you pick a lot here.
          </p>
          <ResponsiveTable
            columns={lotColumns}
            data={lotPages.pageData}
            rowKey={(l) => l.id}
            onRowClick={(l) => l.production_run_id && setRunId(l.production_run_id)}
            rowClassName={(l) => {
              const d = daysToExpiry(l.expires_on);
              return d !== null && d < 0 ? 'bg-red-50/60 dark:bg-red-500/5' : undefined;
            }}
            emptyState={<EmptyState icon={Layers} tone="neutral" title="No lots in stock" body="Each approved batch becomes a lot with its own number and expiry." />}
          />
          <TablePagination page={lotPages.page} pageCount={lotPages.pageCount} total={lotPages.total} pageSize={lotPages.pageSize} onPageChange={lotPages.setPage} />
        </TabsContent>

        {/* ── Items ── */}
        <TabsContent value="items" className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <FilterChips<typeof itemFilter> label="Filter items" value={itemFilter} onChange={setItemFilter} options={[
              { value: 'produced', label: 'Finished & semi-finished', count: summary.producedCount },
              { value: 'raw', label: 'Raw materials', count: items.length - summary.producedCount },
              { value: 'all', label: 'All', count: items.length },
            ]} />
            <div className="relative sm:w-64">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input aria-label="Search items" placeholder="Search items" className="pl-9" value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)} />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Mark what you make as a finished good, and give items their pack sizes (bag, carton, gram) so recipes and runs can use them.
          </p>
          <ResponsiveTable
            columns={itemColumns} data={itemPages.pageData} rowKey={(i) => i.id}
            onRowClick={canEditItems ? (i) => { setEditingItem(i); setItemOpen(true); } : undefined}
            // A phone row is two lines: item and stock, then its kind and units.
            // A tap opens the same set-up sheet as the row's button did.
            mobileTitle={(i) => i.name}
            mobileSubtitle={(i) => <>{ITEM_CLASS_LABEL[i.item_class]} · {i.units.map((u) => (u.factor === 1 ? u.name : `${u.name} = ${fmtQty(u.factor)} ${i.uom}`)).join(' · ')}</>}
            mobileCompact={() => null}
            emptyState={<EmptyState icon={Boxes} tone="neutral" title="Nothing here"
              body={itemFilter === 'produced' ? 'No finished goods yet. Switch to Raw materials or All and set one up.' : 'No items match.'} />}
          />
          <TablePagination page={itemPages.page} pageCount={itemPages.pageCount} total={itemPages.total} pageSize={itemPages.pageSize} onPageChange={itemPages.setPage} />
        </TabsContent>
      </Tabs>

      <RecordProductionSheet
        open={recordOpen} onOpenChange={setRecordOpen}
        items={items} recipes={recipes} warehouses={warehouses} initialRecipeId={recordRecipe} editRun={editRun}
        onSaved={(id) => { refresh(); setTab('runs'); setRunId(id); }}
      />
      <RecipeSheet
        open={recipeOpen} onOpenChange={setRecipeOpen}
        recipe={recipes.find((r) => r.id === editingRecipe) ?? null} items={items}
        onSaved={refresh}
      />
      <ItemSetupSheet item={editingItem} open={itemOpen} onOpenChange={setItemOpen} onSaved={refresh} />

      <RunPanel
        run={run} onClose={() => setRunId(null)}
        data={data} canApprove={canApprove} isAdmin={isAdmin} userId={user?.id ?? null}
        onEdit={canRecord && data.lineReady ? (r) => { setRunId(null); setEditRun(r); setRecordOpen(true); } : undefined}
        onDone={(msg) => { toast({ title: msg }); refresh(); }}
        onError={(e) => toast({ title: 'Could not complete that', description: e.message, variant: 'destructive' })}
      />

      <LotActionDialog
        lot={lotAction} item={lotAction ? itemById.get(lotAction.product_id) ?? null : null}
        onClose={() => setLotAction(null)}
        onDone={(msg) => { toast({ title: msg }); refresh(); }}
        onError={(e) => toast({ title: 'Could not record that', description: e.message, variant: 'destructive' })}
      />
    </div>
  );
}
