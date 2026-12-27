import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import type Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useMediaQuery } from '@/hooks/use-media-query';

// ─────────────────────────────────────────────────────────────────────────────
// Smooth page scrolling, and a new page starting at its top.
//
// Lenis eases the steps of a mouse wheel. A phone or tablet already scrolls
// smoothly and off the main thread; taking that over makes it worse, so there
// Lenis is never downloaded. The same goes for anyone who asks their device
// for less motion.
//
// It eases the page only. Dialogs, menus, side panels and tables that scroll
// on their own keep the browser's scrolling (allowNestedScroll), and while an
// overlay has the page locked, Lenis leaves the wheel alone.
// ─────────────────────────────────────────────────────────────────────────────

/** Radix marks <body> while a dialog, sheet, menu or select has locked the page. */
const pageLocked = () => document.body.hasAttribute('data-scroll-locked');

/** The page a path belongs to. /business/invoices/:id opens over the list, so it is not a new page. */
const pageOf = (pathname: string) => pathname.replace(/^(\/business\/invoices)\/.*$/, '$1');

export default function SmoothScroll() {
  const hasMouse = useMediaQuery('(any-hover: hover) and (any-pointer: fine)');
  const lessMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const lenis = useRef<Lenis | null>(null);
  const page = pageOf(useLocation().pathname);
  const how = useNavigationType();
  const last = useRef(page);

  useEffect(() => {
    if (!hasMouse || lessMotion) return;
    let gone = false;
    import('lenis')
      .then(({ default: Lenis }) => {
        if (gone) return;
        lenis.current = new Lenis({
          autoRaf: true,
          // Short: this is a work tool, and the page must not trail the hand.
          lerp: 0.16,
          allowNestedScroll: true,
          smoothKeyboard: false,
          virtualScroll: () => !pageLocked(),
        });
      })
      .catch(() => { /* offline or a stale deploy: the browser's own scrolling stays */ });
    return () => {
      gone = true;
      lenis.current?.destroy();
      lenis.current = null;
    };
  }, [hasMouse, lessMotion]);

  // Back and Forward keep the place the browser remembers.
  useEffect(() => {
    if (last.current === page) return;
    last.current = page;
    if (how === 'POP') return;
    if (lenis.current) lenis.current.scrollTo(0, { immediate: true, force: true });
    else window.scrollTo(0, 0);
  }, [page, how]);

  return null;
}
