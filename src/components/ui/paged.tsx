import { useEffect, useRef, useState, type ReactNode } from 'react';
import { TablePagination } from '@/components/ui/table-pagination';

/**
 * Shows a long list one page at a time. `children` receives the rows of the
 * current page; the pager appears only when there is more than one page.
 * Pass `resetKey` (the sort or filters) to go back to page 1 when it changes.
 * Losing a row, say by approving it, keeps you on the page you were on.
 */
export function Paged<T>({ items, pageSize = 50, resetKey, inset, children }: {
  items: T[]; pageSize?: number; resetKey?: string;
  /** Pads the pager, for lists inside a card with no padding. */
  inset?: boolean;
  children: (rows: T[]) => ReactNode;
}) {
  const top = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [resetKey]);

  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pageCount);
  const go = (next: number) => {
    setPage(next);
    // The pager is under the list, so start the next page from its top.
    top.current?.scrollIntoView({ block: 'start' });
  };

  return (
    <div ref={top} className="scroll-mt-24">
      {children(items.slice((current - 1) * pageSize, current * pageSize))}
      {pageCount > 1 && (
        <div className={inset ? 'px-4 pb-4' : undefined}>
          <TablePagination page={current} pageCount={pageCount} total={items.length} pageSize={pageSize} onPageChange={go} />
        </div>
      )}
    </div>
  );
}
