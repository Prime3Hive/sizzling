import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// A new page starts at its top; Back and Forward keep the place the browser
// remembers. Scrolling itself is the browser's own: the Lenis smooth-scroll
// library that used to live here was removed (a 25 kB chunk on every page for
// an effect a work tool does not need).

/** The page a path belongs to. /business/invoices/:id opens over the list, so it is not a new page. */
const pageOf = (pathname: string) => pathname.replace(/^(\/business\/invoices)\/.*$/, '$1');

export default function SmoothScroll() {
  const page = pageOf(useLocation().pathname);
  const how = useNavigationType();
  const last = useRef(page);

  useEffect(() => {
    if (last.current === page) return;
    last.current = page;
    if (how === 'POP') return;
    window.scrollTo(0, 0);
  }, [page, how]);

  return null;
}
