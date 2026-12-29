// The lighter list page for a phone.
//
// A list page used to put its heading, action buttons, a row of figure cards,
// tabs and a wrap of filter fields above the first record: two screens of
// controls before any data. On a phone these two pieces fold that down to
// three short rows, and leave the desktop exactly as it was:
//
//   <PhoneSummary>  the figure cards become one line; tap it to see them.
//   <ListToolbar>   search, one Filters button (the fields open in a sheet)
//                   and the page's main action.
//
// With <ResponsiveTable mobileCompact> for the rows, that is the whole pattern.

import * as React from 'react';
import { ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';

/** Tailwind's `md`: below it, the phone layout. */
const WIDE = '(min-width: 768px)';

// ── Summary ──────────────────────────────────────────────────────────────────

export interface SummaryFigure {
  label: string;
  value: React.ReactNode;
  /** Draw the value in the alert colour (something overdue, say). */
  alert?: boolean;
}

/**
 * On a phone: one line with the page's two or three headline figures, which
 * opens to show `children` (the full cards). From md up: just `children`.
 */
export function PhoneSummary({ figures, children, className }: {
  figures: SummaryFigure[];
  children: React.ReactNode;
  className?: string;
}) {
  const wide = useMediaQuery(WIDE);
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  if (wide) return <>{children}</>;

  return (
    <div className={cn('rounded-xl border bg-card', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-0.5">
          {figures.map((f) => (
            <span key={f.label} className="flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-xs text-muted-foreground">{f.label}</span>
              <span className={cn('text-sm font-bold tabular-nums', f.alert && 'text-destructive')}>{f.value}</span>
            </span>
          ))}
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
        <span className="sr-only">{open ? 'Hide the figures' : 'Show all the figures'}</span>
      </button>
      {open && <div id={id} className="space-y-3 border-t p-3">{children}</div>}
    </div>
  );
}

// ── Search, filters and the main action ──────────────────────────────────────

export interface ToolbarFilter {
  /** Shown above the field in the phone's sheet. */
  label: string;
  node: React.ReactNode;
}

export function ListToolbar({
  search, onSearch, searchPlaceholder = 'Search…', filters = [], activeCount = 0, onClear, action, extra, className, searchClassName,
}: {
  search: string;
  onSearch: (value: string) => void;
  searchPlaceholder?: string;
  filters?: ToolbarFilter[];
  /** How many filters are narrowing the list (not counting the search). */
  activeCount?: number;
  onClear?: () => void;
  /** The page's main action. On a phone it sits at the end of the row. */
  action?: React.ReactNode;
  /** Other controls that belong with the filters (a "show archived" switch). */
  extra?: React.ReactNode;
  className?: string;
  /** Desktop only: classes for the search box, to keep a width it had before (max-w-sm). */
  searchClassName?: string;
}) {
  const wide = useMediaQuery(WIDE);
  const [sheet, setSheet] = React.useState(false);

  const box = (
    <div className={cn('relative min-w-0 flex-1', wide && 'min-w-48', wide && searchClassName)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        enterKeyHint="search"
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        className="pl-9"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
      />
    </div>
  );

  if (wide) {
    return (
      <div className={cn('flex flex-wrap items-center gap-2', className)}>
        {box}
        {filters.map((f) => <React.Fragment key={f.label}>{f.node}</React.Fragment>)}
        {(activeCount > 0 || search) && onClear && (
          <Button variant="ghost" size="sm" onClick={onClear}><X className="mr-1 h-4 w-4" aria-hidden />Clear</Button>
        )}
        {extra}
      </div>
    );
  }

  return (
    <div className={cn('flex items-center gap-2', className)}>
      {box}
      {(filters.length > 0 || extra) && (
        <Button variant="outline" className="relative shrink-0 px-3" onClick={() => setSheet(true)}
          aria-label={activeCount ? `Filters, ${activeCount} on` : 'Filters'}>
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
          <span className="ml-1.5">Filters</span>
          {activeCount > 0 && (
            <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground">
              {activeCount}
            </span>
          )}
        </Button>
      )}
      {action}

      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side="bottom" className="flex flex-col gap-0">
          <SheetHeader className="text-left">
            <SheetTitle>Filters</SheetTitle>
            <SheetDescription className="sr-only">Narrow the list</SheetDescription>
          </SheetHeader>
          <div className="mt-4 grid gap-4">
            {filters.map((f) => (
              // The fields are sized for a desktop row; in the sheet each takes the full width.
              <div key={f.label} className="grid gap-1.5 [&>:last-child]:!w-full">
                <span className="text-sm font-medium">{f.label}</span>
                {f.node}
              </div>
            ))}
            {extra && <div className="[&>*]:w-full">{extra}</div>}
          </div>
          <div className="mt-6 flex gap-2">
            {onClear && (
              <Button variant="outline" className="h-12 flex-1" disabled={activeCount === 0 && !search}
                onClick={() => { onClear(); setSheet(false); }}>
                Clear
              </Button>
            )}
            <Button className="h-12 flex-1" onClick={() => setSheet(false)}>Show results</Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
