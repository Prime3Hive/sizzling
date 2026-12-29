import { supabase } from '@/integrations/supabase/client';
import { withTimeout } from '@/lib/saveFile';

const NOT_RECORDED = 'The export could not be recorded in the audit log, so the file was not made. Check your connection and try again.';

/**
 * Record an export in the audit log before the file is made. The file is built
 * in the browser, so the record is the server's note that this person asked
 * for it: who, what and when.
 *
 * If the export cannot be recorded it is not made. The one exception is a
 * database that does not have log_export() yet (migration 20261226600000 not
 * applied), where exports carry on as before.
 */
export async function logExport(what: string, format: string, rows?: number): Promise<void> {
  // A phone on a weak signal can leave this call hanging; give up after 15 seconds
  // so the button stops spinning and the person is told why.
  const { error } = await withTimeout<{ error: { code?: string } | null }>(
    (supabase as any).rpc('log_export', { p_what: what, p_format: format, p_rows: rows ?? null }),
    15_000,
    NOT_RECORDED,
  );
  if (!error) return;
  if (error.code === 'PGRST202' || error.code === '42883') return;
  throw new Error(NOT_RECORDED);
}
