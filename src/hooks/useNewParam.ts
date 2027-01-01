import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * `?new=` opens a page's create form: the phone's ＋ New sheet and the search
 * palette link there with `?new=1`, or a kind such as `?new=expense`.
 *
 * The return value is what the page was opened with, for a `useState`
 * initialiser. `onNew` is called for every request that arrives later, while
 * the page is already on screen: without it, "New expense" chosen from the
 * palette on Expenses itself did nothing and left `?new=1` in the address.
 *
 * Either way the parameter is stripped with a replace, so Back, a refresh or a
 * shared link don't pop the form open again.
 */
export function useNewParam(onNew?: (kind: string) => void): string | null {
  const [params, setParams] = useSearchParams();
  const [wanted] = useState(() => params.get('new'));
  const arrived = useRef(false);
  const callback = useRef(onNew);
  callback.current = onNew;

  const value = params.get('new');
  useEffect(() => {
    const onArrival = !arrived.current;
    arrived.current = true;
    if (!value) return;
    // On arrival the page's own initial state opens the form.
    if (!onArrival) callback.current?.(value);
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
    // `params` is read fresh each time `value` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return wanted;
}
