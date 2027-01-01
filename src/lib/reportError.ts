import { useEffect } from 'react';
import * as Sentry from '@sentry/react';

/**
 * Send a failed query's error to Sentry, once per error. The screen shows a
 * plain sentence and a retry; the database's own words (table names, column
 * numbers, constraint names) go here, where someone can act on them.
 */
export function useReportedError(error: unknown): void {
  useEffect(() => {
    if (!error) return;
    const e = error as { message?: string; code?: string; details?: string; hint?: string };
    Sentry.captureException(error instanceof Error ? error : new Error(e.message ?? 'Query failed'), {
      extra: { code: e.code, details: e.details, hint: e.hint },
    });
  }, [error]);
}
