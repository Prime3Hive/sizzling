// The export libraries (jsPDF, xlsx, docx, html2canvas) are 50–145 kB each over
// the wire, so they are fetched only when someone exports. On a phone that
// fetch is the slow part, and it used to have no end: a stalled connection left
// the button spinning for good. Here each load has a time limit, a failed load
// can be tried again, and the fetch can be started early (when the export menu
// opens) so it overlaps the audit-log call and the person's choice of format.

import { withTimeout } from '@/lib/saveFile';

const LOAD_TIMEOUT_MS = 45_000;
const LOAD_FAILED =
  'The export tool could not be loaded. Check your connection and try again. If it keeps failing, reload the page.';

function once<T>(factory: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    if (!loading) {
      loading = withTimeout(factory(), LOAD_TIMEOUT_MS, LOAD_FAILED).catch((err) => {
        loading = null; // the next tap tries again
        console.error('Export library failed to load', err);
        throw new Error(LOAD_FAILED);
      });
    }
    return loading;
  };
}

export const loadJsPdf = once(() => import('jspdf'));
export const loadXlsx = once(() => import('xlsx'));
export const loadDocx = once(() => import('docx'));
export const loadHtml2canvas = once(() => import('html2canvas'));

/** Start fetching what a format needs, without waiting for it. */
export function warmExport(format: 'pdf' | 'xlsx' | 'csv' | 'docx' | 'all'): void {
  const quiet = (p: Promise<unknown>) => { p.catch(() => { /* reported when the export runs */ }); };
  if (format === 'pdf' || format === 'all') quiet(loadJsPdf());
  if (format === 'xlsx' || format === 'all') quiet(loadXlsx());
  if (format === 'docx') quiet(loadDocx());
}
