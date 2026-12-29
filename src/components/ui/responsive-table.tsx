import * as React from "react";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";

// ─────────────────────────────────────────────────────────────────────────────
// ResponsiveTable
//
// A single column definition drives both a desktop <table> and a stacked
// card layout on small screens, so every list in the app reads cleanly on a
// phone without bespoke per-page markup.
//
// Only the layout that fits the screen is rendered. Drawing both and hiding
// one with CSS doubled the DOM (and every cell renderer call) on list pages.
// ─────────────────────────────────────────────────────────────────────────────

export interface ResponsiveColumn<T> {
  /** Stable key for the column. */
  key: string;
  /** Header label (desktop table head + mobile card row label). */
  header?: React.ReactNode;
  /** Cell renderer. */
  cell: (row: T) => React.ReactNode;
  /** Text alignment for the desktop cell. */
  align?: "left" | "right" | "center";
  /** Extra classes for the desktop cell. */
  className?: string;
  /** Extra classes for the desktop header. */
  headClassName?: string;
  /** Render this column as the card title (top row) on mobile. */
  primary?: boolean;
  /** Hide this column from the mobile card entirely. */
  hideOnMobile?: boolean;
  /** Render full-width at the foot of the mobile card (e.g. actions). */
  mobileFooter?: boolean;
}

interface ResponsiveTableProps<T> {
  columns: ResponsiveColumn<T>[];
  data: T[];
  rowKey: (row: T, index: number) => string;
  onRowClick?: (row: T) => void;
  /** Optional secondary line under the title on the mobile card. */
  mobileSubtitle?: (row: T) => React.ReactNode;
  className?: string;
  rowClassName?: (row: T) => string | undefined;
  emptyState?: React.ReactNode;
  /**
   * Phone only: a two-line row in place of the card. Line one is the title and
   * the headline figure; line two is the subtitle and whatever this returns
   * (a status pill). The other columns are left to the record's own screen.
   */
  mobileCompact?: (row: T) => React.ReactNode;
  /** Phone only, with mobileCompact: a one-line title in place of the primary column's cell. */
  mobileTitle?: (row: T) => React.ReactNode;
  /** Phone only: rows drawn at first, and added by "Show more". Default 20. */
  mobilePageSize?: number;
}

const alignCls = (a?: "left" | "right" | "center") =>
  a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left";

export function ResponsiveTable<T>({
  columns,
  data,
  rowKey,
  onRowClick,
  mobileSubtitle,
  className,
  rowClassName,
  emptyState,
  mobileCompact,
  mobileTitle,
  mobilePageSize = 20,
}: ResponsiveTableProps<T>) {
  // Tailwind's `md` breakpoint. Read with matchMedia, so the first paint is
  // already the right layout and nothing flips after mount.
  const wide = useMediaQuery("(min-width: 768px)");

  // A phone draws a screenful or two, not the whole list: a few hundred cards
  // is what made long lists slow to open and jerky to scroll. A different list
  // (a filter, another tab) starts from the top again.
  const [shown, setShown] = React.useState(mobilePageSize);
  React.useEffect(() => { setShown(mobilePageSize); }, [data.length, mobilePageSize]);

  if (data.length === 0 && emptyState) {
    return <>{emptyState}</>;
  }

  if (wide) {
    return (
      <div className={cn("overflow-x-auto", className)}>
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((c) => (
                <TableHead key={c.key} className={cn(alignCls(c.align), c.headClassName)}>
                  {c.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((row, i) => (
              <TableRow
                key={rowKey(row, i)}
                className={cn(onRowClick && "cursor-pointer hover:bg-muted/30", rowClassName?.(row))}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((c) => (
                  <TableCell key={c.key} className={cn(alignCls(c.align), c.className)}>
                    {c.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }

  // ── Phone: one card per row ──
  // The title leads, the row's headline figure (its first right-aligned
  // column, usually the amount) sits opposite it where the eye expects a
  // number, and the rest follow as labelled pairs.
  const primary = columns.find((c) => c.primary) ?? columns[0];
  const footerCols = columns.filter((c) => c.mobileFooter);
  const trailing = columns.find(
    (c) => c !== primary && c.align === "right" && !c.mobileFooter && !c.hideOnMobile,
  );
  const bodyCols = columns.filter(
    (c) => c !== primary && c !== trailing && !c.mobileFooter && !c.hideOnMobile,
  );

  const visible = data.length > shown ? data.slice(0, shown) : data;
  const more = data.length - visible.length;
  const showMore = more > 0 && (
    <div className="py-3">
      <button type="button" onClick={() => setShown((n) => n + mobilePageSize)}
        className="h-11 w-full rounded-lg border bg-card text-sm font-semibold">
        Show {Math.min(more, mobilePageSize)} more
        <span className="font-normal text-muted-foreground"> · {more} left</span>
      </button>
    </div>
  );

  if (mobileCompact) {
    return (
      <div className={cn("divide-y divide-border", className)}>
        {visible.map((row, i) => {
          const open = onRowClick ? () => onRowClick(row) : undefined;
          return (
            <div
              key={rowKey(row, i)}
              className={cn("px-1 py-3", open && "cursor-pointer active:bg-muted/40", rowClassName?.(row))}
              onClick={open}
              role={open ? "button" : undefined}
              tabIndex={open ? 0 : undefined}
              onKeyDown={open ? (e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
              } : undefined}
            >
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-snug">{mobileTitle ? mobileTitle(row) : primary.cell(row)}</div>
                {trailing && <div className="shrink-0 text-right text-[15px] font-bold tabular-nums">{trailing.cell(row)}</div>}
              </div>
              <div className="mt-1 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{mobileSubtitle?.(row)}</div>
                <div className="shrink-0">{mobileCompact(row)}</div>
              </div>
            </div>
          );
        })}
        {showMore}
      </div>
    );
  }

  return (
      <div className="divide-y divide-border">
        {visible.map((row, i) => {
          const open = onRowClick ? () => onRowClick(row) : undefined;
          return (
            <div
              key={rowKey(row, i)}
              className={cn(
                "py-3.5 px-1 first:pt-1",
                open && "cursor-pointer active:bg-muted/40",
                rowClassName?.(row),
              )}
              onClick={open}
              role={open ? "button" : undefined}
              tabIndex={open ? 0 : undefined}
              onKeyDown={open ? (e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
              } : undefined}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold leading-snug">{primary.cell(row)}</div>
                  {mobileSubtitle && (
                    <div className="mt-0.5 text-[12.5px] text-muted-foreground [overflow-wrap:anywhere]">{mobileSubtitle(row)}</div>
                  )}
                </div>
                {trailing && (
                  <div className="max-w-[60%] shrink-0 text-right text-[15px] font-bold tabular-nums">{trailing.cell(row)}</div>
                )}
              </div>

              {bodyCols.length > 0 && (
                <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2">
                  {bodyCols.map((c) => (
                    <div key={c.key} className="flex min-w-0 flex-col">
                      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {c.header}
                      </dt>
                      <dd className="text-sm">{c.cell(row)}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {footerCols.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                  {footerCols.map((c) => (
                    <div key={c.key} className="w-full">{c.cell(row)}</div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {showMore}
      </div>
  );
}
