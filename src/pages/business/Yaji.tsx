import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRightLeft, Boxes, ChefHat, DatabaseZap, Factory, Loader2, Package, Pencil, Plus, Settings2, Wallet,
} from 'lucide-react';
import { useRoles } from '@/hooks/useRoles';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { useNewParam } from '@/hooks/useNewParam';
import { usePagination } from '@/hooks/usePagination';
import { useProductionData, type Lot, type ProdItem, type Recipe, type Run } from '@/hooks/useProductionData';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ResponsiveTable, type ResponsiveColumn } from '@/components/ui/responsive-table';
import { TablePagination } from '@/components/ui/table-pagination';
import { EmptyState, FilterChips, PageHeader, StatTile, StatusPill } from '@/components/shell/ui';
import { PhoneSummary } from '@/components/shell/phone';
import { canYaji } from '@/components/shell/navigation';
import { formatNairaCompact } from '@/lib/currency';
import { formatDate, monthStart, todayLagos } from '@/lib/dates';
import { RUN_STATUS_LABEL, batchCost, daysToExpiry, fmtQty } from '@/lib/production';
import { YAJI_PRODUCTS, loadMaterialMovements, materialFlows, setYajiMaterial, setupYaji } from '@/lib/yaji';
import { RUN_TONE } from '@/components/production/runTone';
import RecordProductionSheet from '@/components/production/RecordProductionSheet';
import RecipeSheet from '@/components/production/RecipeSheet';
import ItemSetupSheet from '@/components/production/ItemSetupSheet';
import RunPanel from '@/components/production/RunPanel';
import LotActionDialog from '@/components/production/LotActionDialog';
import ExpiryPill from '@/components/production/ExpiryPill';
import YajiFinance from '@/components/production/YajiFinance';
import { AddMaterialSheet, MoveToYajiSheet } from '@/components/production/YajiMaterialSheets';

type RunFilter = 'all' | 'submitted' | 'approved' | 'other';
const CLOSED = ['rejected', 'cancelled', 'reversed'];

export default function Yaji() {
  const { can, hasPermission, isAdmin, isManager } = useRoles();
  const { user } = useAuth();
  const { toast } = useToast();
  const canRecord = canYaji({ can, hasPermission }, 'create');
  const canApprove = canYaji({ can, hasPermission }, 'update');
  const canMoveStock = hasPermission('inventory', 'create');
  const canEditInventory = hasPermission('inventory', 'update');
  const canEditItems = canEditInventory || hasPermission('production', 'update');
  const canSetUp = canApprove || canEditInventory;
  const canSeeFinance = canApprove
    || can('financial_report', 'view', isAdmin || isManager || hasPermission('finance', 'view'), true);

  const data = useProductionData('yaji');
  const { items, recipes, runs, lots, warehouses, itemById, lotById, nameOf, refresh, isLoading, error, lineReady } = data;

  const wantsNew = useNewParam((kind) => { if (kind === '1' && canRecord) openRecord(null); });
  const [tab, setTab] = useState('stock');
  const [recordOpen, setRecordOpen] = useState(wantsNew === '1' && canRecord);
  const [recordRecipe, setRecordRecipe] = useState<string | null>(null);
  const [editRun, setEditRun] = useState<Run | null>(null);
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [runFilter, setRunFilter] = useState<RunFilter>('all');
  const [lotAction, setLotAction] = useState<Lot | null>(null);
  const [setupItem, setSetupItem] = useState<ProdItem | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTo, setMoveTo] = useState<string | null>(null);

  const { products, materials, yajiItems } = useMemo(() => {
    const yaji = items.filter((i) => i.product_line === 'yaji');
    return { yajiItems: yaji, products: yaji.filter((i) => i.for_sale), materials: yaji.filter((i) => !i.for_sale) };
  }, [items]);
  // A batch recorded on the Production page can hold other items; keep them
  // choosable while that batch is being corrected.
  const sheetItems = useMemo(() => {
    const inRun = new Set(editRun?.production_run_inputs.map((i) => i.product_id));
    return inRun.size ? items.filter((i) => i.product_line === 'yaji' || inRun.has(i.id)) : yajiItems;
  }, [items, yajiItems, editRun]);

  const since = monthStart(todayLagos());
  const materialIds = useMemo(() => materials.map((m) => m.id).sort(), [materials]);
  const flowsQ = useQuery({
    queryKey: ['production', 'yaji', 'movements', since, materialIds],
    queryFn: async () => materialFlows(await loadMaterialMovements(materialIds, since)),
    enabled: materialIds.length > 0,
  });

  const summary = useMemo(() => {
    const active = lots.filter((l) => l.status === 'active' && l.qty_remaining > 0);
    const waiting = new Map<string, number>();
    for (const r of runs) if (r.status === 'submitted') waiting.set(r.output_product_id, (waiting.get(r.output_product_id) ?? 0) + r.output_qty);
    return {
      pending: runs.filter((r) => r.status === 'submitted'),
      madeThisMonth: runs.filter((r) => r.status === 'approved' && r.production_date >= since).reduce((s, r) => s + r.output_qty, 0),
      expiring: active.filter((l) => { const d = daysToExpiry(l.expires_on); return d !== null && d <= 14; }),
      lotsShown: lots.filter((l) => l.status === 'pending' || l.qty_remaining > 0),
      waiting,
      bottles: products.reduce((s, i) => s + i.stock, 0),
    };
  }, [lots, runs, products, since]);
  const valueOf = (list: ProdItem[]) => list.reduce((s, i) => s + i.stock * i.cost, 0);

  const shownRuns = useMemo(() => runs.filter((r) =>
    runFilter === 'all' || (runFilter === 'other' ? CLOSED.includes(r.status) : r.status === runFilter)), [runs, runFilter]);
  const runPages = usePagination(shownRuns, 25);
  const lotPages = usePagination(summary.lotsShown, 25);

  const openRecord = (recipeId: string | null) => { setEditRun(null); setRecordRecipe(recipeId); setRecordOpen(true); };
  const openRecipe = (r: Recipe | null) => { setEditingRecipe(r); setRecipeOpen(true); };
  const openMove = (to: string | null) => { setMoveTo(to); setMoveOpen(true); };
  const fail = (title: string) => (e: Error) => toast({ title, description: e.message, variant: 'destructive' });

  const setup = useMutation({
    mutationFn: setupYaji,
    onSuccess: (rows) => {
      refresh();
      toast({ title: 'Yaji products', description: rows.map((r) => `${r.item}: ${r.result}`).join('. ') });
    },
    onError: fail('Could not set up the products'),
  });
  const untag = useMutation({
    mutationFn: (i: ProdItem) => setYajiMaterial(i.id, false),
    onSuccess: (_d, i) => { refresh(); toast({ title: `${i.name} is back in the main store` }); },
    onError: fail('Could not take it off the list'),
  });

  // ── Columns ──────────────────────────────────────────────────────────────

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
      cell: (l) => <>{fmtQty(l.qty_remaining)}<span className="text-muted-foreground"> of {fmtQty(l.qty_produced)}</span></>,
    },
    {
      key: 'act', header: '', align: 'right', mobileFooter: true,
      cell: (l) => l.status === 'pending' ? <StatusPill tone="pending" label="Awaiting approval" />
        : canMoveStock && l.qty_remaining > 0 ? (
          <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setLotAction(l); }}>Use / write off</Button>
        ) : null,
    },
  ];

  const flow = (i: ProdItem) => flowsQ.data?.get(i.id) ?? { received: 0, used: 0, other: 0 };
  const flowCell = (i: ProdItem, n: number) => (flowsQ.isLoading ? '…' : flowsQ.error ? '—' : `${fmtQty(n)} ${i.uom}`);
  const materialColumns: ResponsiveColumn<ProdItem>[] = [
    { key: 'name', header: 'Raw material', primary: true, cell: (i) => <span className="font-semibold">{i.name}</span> },
    { key: 'in', header: 'Received this month', align: 'right', cell: (i) => flowCell(i, flow(i).received) },
    { key: 'out', header: 'Used this month', align: 'right', cell: (i) => flowCell(i, flow(i).used) },
    { key: 'other', header: 'Counts and losses', align: 'right', hideOnMobile: true, cell: (i) => (flow(i).other ? flowCell(i, flow(i).other) : '—') },
    {
      key: 'left', header: 'Remaining', align: 'right',
      cell: (i) => <span className={i.stock <= 0 ? 'font-semibold text-destructive' : 'font-semibold'}>{fmtQty(i.stock)} {i.uom}</span>,
    },
    { key: 'cost', header: 'Cost', align: 'right', cell: (i) => (i.cost > 0 ? `${formatNairaCompact(i.cost)}/${i.uom}` : '—') },
    {
      key: 'act', header: '', align: 'right', mobileFooter: true,
      cell: (i) => (
        <div className="flex justify-end gap-1">
          {canMoveStock && <Button size="sm" variant="outline" onClick={() => openMove(i.id)}>Move in</Button>}
          {canSetUp && (
            <Button size="sm" variant="ghost" disabled={untag.isPending}
              onClick={() => {
                if (window.confirm(`Take ${i.name} off the Yaji raw materials? Its stock goes back to the main store list.`)) untag.mutate(i);
              }}>
              Take off
            </Button>
          )}
        </div>
      ),
    },
  ];

  const runColumns: ResponsiveColumn<Run>[] = [
    {
      key: 'what', header: 'Batch', primary: true,
      cell: (r) => (
        <div className="min-w-0">
          <div className="truncate font-semibold">{itemById.get(r.output_product_id)?.name ?? 'Yaji'}</div>
          <div className="text-xs text-muted-foreground">{r.run_number} · {nameOf(r.recorded_by)}</div>
        </div>
      ),
    },
    { key: 'date', header: 'Date', cell: (r) => formatDate(r.production_date) },
    { key: 'qty', header: 'Bottles', align: 'right', cell: (r) => fmtQty(r.output_qty) },
    { key: 'lot', header: 'Lot', hideOnMobile: true, cell: (r) => <span className="font-mono text-xs">{(r.lot_id && lotById.get(r.lot_id)?.lot_number) || '—'}</span> },
    { key: 'cost', header: 'Cost / bottle', align: 'right', hideOnMobile: true, cell: (r) => (r.unit_cost != null ? formatNairaCompact(Number(r.unit_cost)) : '—') },
    { key: 'status', header: 'Status', mobileFooter: true, cell: (r) => <StatusPill tone={RUN_TONE[r.status]} label={RUN_STATUS_LABEL[r.status]} /> },
  ];

  // ── Before there is anything to show ─────────────────────────────────────

  const header = (actions?: React.ReactNode) => (
    <PageHeader title="Yaji" description="Raw materials, batches and bottles of Beef, Garlic, Daddawa and Danwake Yaji." actions={actions} />
  );

  if (error) {
    return (
      <div className="space-y-6">{header()}
        <EmptyState icon={DatabaseZap} tone="neutral" title="Could not load Yaji" body={(error as Error).message}
          action={<Button onClick={() => data.refetch()}>Try again</Button>} />
      </div>
    );
  }
  if (!isLoading && !lineReady) {
    return (
      <div className="space-y-6">{header()}
        <EmptyState icon={DatabaseZap} tone="neutral" title="Yaji is not switched on yet"
          body="The database update 20261228200000_yaji_inventory has to be applied first." />
      </div>
    );
  }

  const missing = isLoading ? [] : YAJI_PRODUCTS.filter((n) => !products.some((p) => p.name.trim().toLowerCase() === n.toLowerCase()));
  const setupButton = canSetUp ? (
    <Button onClick={() => setup.mutate()} disabled={setup.isPending}>
      {setup.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Set up the products
    </Button>
  ) : undefined;

  if (!isLoading && products.length === 0) {
    return (
      <div className="space-y-6">{header()}
        <EmptyState icon={Package} tone="neutral" title="Set up the four Yaji products"
          body={canSetUp
            ? 'This adds Beef, Garlic, Daddawa and Danwake Yaji as 250 g bottles at ₦8,000 each. Products that already exist under those names are used, and their price is set to ₦8,000.'
            : 'Someone who approves Yaji has to set up the products first.'}
          action={setupButton} />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-md:space-y-3">
      {header(<>
        {canApprove && <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => openRecipe(null)}><ChefHat className="mr-2 h-4 w-4" />New recipe</Button>}
        {canRecord && <Button className="flex-1 sm:flex-none" onClick={() => openRecord(null)}><Plus className="mr-2 h-4 w-4" />Record batch</Button>}
      </>)}

      {missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-4 text-sm">
          <span>Not set up: {missing.join(', ')}.</span>{setupButton}
        </div>
      )}

      {/* The figures. One line on a phone, which opens to the tiles. */}
      <PhoneSummary figures={[
        { label: 'Bottles', value: isLoading ? '…' : fmtQty(summary.bottles) },
        { label: 'Pending', value: isLoading ? '…' : String(summary.pending.length) },
        ...(summary.expiring.length > 0 ? [{ label: 'Expiring', value: String(summary.expiring.length), alert: true }] : []),
      ]}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Bottles in stock" loading={isLoading} value={fmtQty(summary.bottles)} sub={`${fmtQty(summary.bottles / 4)} kg`} />
        <StatTile label="Made this month" loading={isLoading} value={fmtQty(summary.madeThisMonth)} sub="Bottles, approved batches" />
        <StatTile label="Waiting for approval" loading={isLoading} value={summary.pending.length}
          sub={canApprove ? 'Open one to approve it' : 'Stock moves once approved'} />
        <StatTile label="Expiring within 14 days" loading={isLoading} value={summary.expiring.length}
          sub={<span className="block truncate">{summary.expiring.length ? summary.expiring.slice(0, 2).map((l) => l.lot_number).join(', ') : 'Nothing close to expiry'}</span>} />
      </div>
      </PhoneSummary>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="stock" className="gap-1.5"><Package className="h-4 w-4" />Stock</TabsTrigger>
          <TabsTrigger value="materials" className="gap-1.5"><Boxes className="h-4 w-4" />Raw materials</TabsTrigger>
          <TabsTrigger value="batches" className="gap-1.5"><Factory className="h-4 w-4" />Batches</TabsTrigger>
          <TabsTrigger value="recipes" className="gap-1.5"><ChefHat className="h-4 w-4" />Recipes</TabsTrigger>
          {canSeeFinance && <TabsTrigger value="finance" className="gap-1.5"><Wallet className="h-4 w-4" />Finance</TabsTrigger>}
        </TabsList>

        {/* ── Stock ── */}
        <TabsContent value="stock" className="space-y-5">
          {isLoading ? <Skeleton className="h-40 w-full" /> : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {products.map((p) => {
                const waiting = summary.waiting.get(p.id) ?? 0;
                return (
                  <div key={p.id} className="flex flex-col gap-2 rounded-2xl border bg-card p-4">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold">{p.name}</span>
                      {p.stock <= 0 && <StatusPill tone="bad" label="Out of stock" />}
                    </div>
                    <div className="font-display text-2xl font-bold tabular-nums">
                      {fmtQty(p.stock)} <span className="text-sm font-medium text-muted-foreground">{p.uom}{p.stock === 1 ? '' : 's'}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatNairaCompact(p.price)} each{p.cost > 0 && `, costs ${formatNairaCompact(p.cost)} to make`}
                    </div>
                    {waiting > 0 && <div className="text-xs text-amber-700 dark:text-amber-400">{fmtQty(waiting)} more waiting for approval</div>}
                    {canEditItems && (
                      <Button size="sm" variant="ghost" className="mt-auto self-start" onClick={() => setSetupItem(p)}>
                        <Settings2 className="mr-1.5 h-4 w-4" />{p.shelf_life_days ? `${p.shelf_life_days}d shelf life` : 'Set shelf life'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold">Lots</h2>
              <p className="text-sm text-muted-foreground">
                Bottles leave stock when an <Link to="/business/invoices" className="underline underline-offset-2">invoice</Link> is issued, from the lot that expires first.
              </p>
            </div>
            {!isLoading && (
              <ResponsiveTable columns={lotColumns} data={lotPages.pageData} rowKey={(l) => l.id}
                onRowClick={(l) => l.production_run_id && setRunId(l.production_run_id)}
                emptyState={<EmptyState icon={Package} tone="neutral" title="No bottles in stock" body="Each approved batch becomes a lot with its own number." />} />
            )}
            <TablePagination page={lotPages.page} pageCount={lotPages.pageCount} total={lotPages.total} pageSize={lotPages.pageSize} onPageChange={lotPages.setPage} />
          </section>
        </TabsContent>

        {/* ── Raw materials ── */}
        <TabsContent value="materials" className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <p className="max-w-2xl text-sm text-muted-foreground">
              Kept apart from the kitchen’s stock. New stock arrives by receiving a purchase order for the item, by a purchase
              recorded in Inventory, or by moving it from the main store.
            </p>
            <div className="flex shrink-0 flex-wrap gap-2">
              {canMoveStock && materials.length > 0 && (
                <Button variant="outline" size="sm" onClick={() => openMove(null)}><ArrowRightLeft className="mr-1.5 h-4 w-4" />Move from main store</Button>
              )}
              {(canRecord || canSetUp) && <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="mr-1.5 h-4 w-4" />Add raw material</Button>}
            </div>
          </div>
          {flowsQ.error && <p className="text-sm text-destructive">Could not load this month’s movements: {(flowsQ.error as Error).message}</p>}
          {isLoading ? <Skeleton className="h-48 w-full" /> : (
            <ResponsiveTable columns={materialColumns} data={materials} rowKey={(i) => i.id}
              emptyState={<EmptyState icon={Boxes} tone="neutral" title="No raw materials yet" body="Add what goes into Yaji: pepper, ginger, garlic, bottles and so on." />} />
          )}
        </TabsContent>

        {/* ── Batches ── */}
        <TabsContent value="batches" className="space-y-4">
          <FilterChips<RunFilter> label="Filter batches" value={runFilter} onChange={setRunFilter} options={[
            { value: 'all', label: 'All', count: runs.length },
            { value: 'submitted', label: 'Pending', count: summary.pending.length },
            { value: 'approved', label: 'Approved', count: runs.filter((r) => r.status === 'approved').length },
            { value: 'other', label: 'Rejected / reversed', count: runs.filter((r) => CLOSED.includes(r.status)).length },
          ]} />
          {isLoading ? <Skeleton className="h-64 w-full" /> : (
            <ResponsiveTable columns={runColumns} data={runPages.pageData} rowKey={(r) => r.id} onRowClick={(r) => setRunId(r.id)}
              // A phone row is two lines: the product and the bottles, then who,
              // when and the status. The batch number, lot and cost are on the batch.
              mobileTitle={(r) => itemById.get(r.output_product_id)?.name ?? 'Yaji'}
              mobileSubtitle={(r) => <>{nameOf(r.recorded_by)} · {formatDate(r.production_date)}</>}
              mobileCompact={(r) => <StatusPill tone={RUN_TONE[r.status]} label={RUN_STATUS_LABEL[r.status]} />}
              emptyState={<EmptyState icon={Factory} tone="neutral" title="No batches here"
                body={canRecord ? 'Record a batch and it goes to someone else to approve.' : 'Batches appear here once someone records them.'} />} />
          )}
          <TablePagination page={runPages.page} pageCount={runPages.pageCount} total={runPages.total} pageSize={runPages.pageSize} onPageChange={runPages.setPage} />
        </TabsContent>

        {/* ── Recipes ── */}
        <TabsContent value="recipes">
          {recipes.length === 0 ? (
            <EmptyState icon={ChefHat} tone="neutral" title="No recipes yet"
              body="A recipe lists what goes into one batch, so recording is a matter of entering how many batches were made."
              action={canApprove ? <Button onClick={() => openRecipe(null)}><Plus className="mr-2 h-4 w-4" />New recipe</Button> : undefined} />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {recipes.map((r) => {
                const out = itemById.get(r.output_product_id);
                const cost = batchCost(
                  r.recipe_lines.map((l) => ({ actual: l.quantity * l.factor, unitCost: itemById.get(l.product_id)?.cost ?? 0 })),
                  r.recipe_costs.map((c) => c.amount), r.batch_yield);
                return (
                  <div key={r.id} className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{r.name}</div>
                        <div className="text-xs text-muted-foreground">Makes {fmtQty(r.batch_yield)} bottles of {out?.name ?? 'Yaji'}</div>
                      </div>
                      {!r.is_active && <StatusPill tone="neutral" label="Not in use" />}
                    </div>
                    <ul className="space-y-0.5 text-sm">
                      {r.recipe_lines.map((l) => (
                        <li key={l.id} className="flex justify-between gap-2">
                          <span className="truncate">{itemById.get(l.product_id)?.name ?? 'Item'}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{fmtQty(l.quantity)} {l.unit_name}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-auto rounded-xl bg-muted/60 px-3 py-2 text-sm">
                      <b className="tabular-nums">{formatNairaCompact(cost.total)}</b><span className="text-muted-foreground"> a batch, </span>
                      <b className="tabular-nums">{formatNairaCompact(cost.perUnit)}</b><span className="text-muted-foreground"> a bottle at today’s costs</span>
                    </div>
                    <div className="flex gap-2">
                      {canRecord && r.is_active && <Button size="sm" className="flex-1" onClick={() => openRecord(r.id)}><Factory className="mr-1.5 h-4 w-4" />Produce</Button>}
                      {canApprove && <Button size="sm" variant="outline" className="flex-1" onClick={() => openRecipe(r)}><Pencil className="mr-1.5 h-4 w-4" />Edit</Button>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {canSeeFinance && (
          <TabsContent value="finance">
            <YajiFinance nameOfItem={(id) => itemById.get(id)?.name ?? 'Yaji'} stockValue={{ materials: valueOf(materials), bottles: valueOf(products) }} />
          </TabsContent>
        )}
      </Tabs>

      <RecordProductionSheet open={recordOpen && !isLoading} onOpenChange={setRecordOpen}
        items={sheetItems} recipes={recipes} warehouses={warehouses} initialRecipeId={recordRecipe} editRun={editRun}
        onSaved={(id) => { refresh(); setTab('batches'); setRunId(id); }} />
      <RecipeSheet open={recipeOpen} onOpenChange={setRecipeOpen} recipe={editingRecipe} items={yajiItems} onSaved={refresh} />
      <ItemSetupSheet item={setupItem} open={!!setupItem} onOpenChange={(o) => { if (!o) setSetupItem(null); }} onSaved={refresh} />
      <AddMaterialSheet open={addOpen} onOpenChange={setAddOpen} items={items} onSaved={refresh} canTag={canSetUp} />
      <MoveToYajiSheet open={moveOpen} onOpenChange={setMoveOpen} items={items} onSaved={refresh} initialTo={moveTo} />

      <RunPanel run={runs.find((r) => r.id === runId) ?? null} onClose={() => setRunId(null)}
        data={data} canApprove={canApprove} isAdmin={isAdmin} userId={user?.id ?? null}
        onEdit={canRecord ? (r) => { setRunId(null); setEditRun(r); setRecordOpen(true); } : undefined}
        onDone={(msg) => { toast({ title: msg }); refresh(); }} onError={fail('Could not complete that')} />
      <LotActionDialog lot={lotAction} item={lotAction ? itemById.get(lotAction.product_id) ?? null : null}
        onClose={() => setLotAction(null)}
        onDone={(msg) => { toast({ title: msg }); refresh(); }} onError={fail('Could not record that')} />
    </div>
  );
}
