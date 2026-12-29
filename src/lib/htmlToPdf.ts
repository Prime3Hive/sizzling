// ─────────────────────────────────────────────────────────────────────────────
// Shared html2canvas capture for the PDF exports (invoice, payslip, staff
// profile).
//
// The naive `html2canvas(el, { scale: 2 })` call works on a desktop browser and
// fails on a phone for three separate reasons, all of which are handled here:
//
//  1. LAYOUT WINDOW. html2canvas re-renders the node inside a cloned iframe
//     sized to `windowWidth`/`windowHeight`, which default to the *device*
//     viewport. On a 375px phone an A4-width (794px) template gets laid out and
//     cropped to 375px, so the export is truncated or blank. Pinning
//     windowWidth to the template's own width makes the capture identical on
//     every device.
//
//  2. SCROLL OFFSET. html2canvas positions the clone using page coordinates. If
//     the user has scrolled — far more likely on a phone, where dialogs scroll
//     internally — the captured region is offset and comes back blank. Pinning
//     scrollX/scrollY to 0 removes that.
//
//  3. CANVAS LIMITS. Mobile Safari refuses to allocate a canvas beyond roughly
//     16.7M pixels (and older iOS caps any single dimension at 4096px). Past
//     the limit the canvas silently comes back blank and `toDataURL` returns
//     "data:," — which then makes jsPDF throw. A long invoice at scale 2 blows
//     straight through that, so the scale is reduced until the canvas fits.
// ─────────────────────────────────────────────────────────────────────────────

import { loadHtml2canvas } from "./exportLibs";

/** Iterative-ish cap used by mobile Safari; stay comfortably under it. */
const MAX_CANVAS_PIXELS = 16_000_000;
/** Older iOS caps a single canvas edge here. */
const MAX_CANVAS_EDGE = 4096;

/**
 * Largest scale (up to `preferred`) at which the element still fits inside the
 * platform canvas limits. Never returns less than 1 — below that the output is
 * illegible, and it's better to let the capture fail loudly than to ship an
 * unreadable PDF.
 */
export function safeCaptureScale(width: number, height: number, preferred = 2): number {
  if (width <= 0 || height <= 0) return preferred;

  const byArea = Math.sqrt(MAX_CANVAS_PIXELS / (width * height));
  const byEdge = Math.min(MAX_CANVAS_EDGE / width, MAX_CANVAS_EDGE / height);

  return Math.max(1, Math.min(preferred, byArea, byEdge));
}

export interface CaptureOptions {
  /** Preferred device-pixel scale; reduced automatically if the canvas would be too large. */
  scale?: number;
  /** Force the layout width of the cloned document. Defaults to the element's own width. */
  width?: number;
  backgroundColor?: string;
}

/**
 * Render a DOM node to a canvas in a way that behaves identically on desktop
 * and mobile. Throws if the browser hands back an empty canvas.
 */
export async function captureElement(
  el: HTMLElement,
  { scale = 2, width, backgroundColor = "#ffffff" }: CaptureOptions = {},
): Promise<HTMLCanvasElement> {
  const { default: html2canvas } = await loadHtml2canvas();

  // offsetWidth/Height are the template's own laid-out box, independent of the
  // device viewport — that is exactly the region we want in the PDF.
  const targetWidth = width ?? (el.offsetWidth || el.scrollWidth);
  const targetHeight = el.offsetHeight || el.scrollHeight;
  // A phone has a fraction of a desktop's memory for canvases; 1.5x is still
  // sharp in print and is a little over half the pixels of 2x.
  const onPhone = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  const finalScale = safeCaptureScale(targetWidth, targetHeight, onPhone ? Math.min(scale, 1.5) : scale);

  const canvas = await html2canvas(el, {
    scale: finalScale,
    useCORS: true,
    logging: false,
    backgroundColor,
    width: targetWidth,
    height: targetHeight,
    // (1) and (2) above — make the capture device-independent.
    windowWidth: targetWidth,
    windowHeight: targetHeight,
    scrollX: 0,
    scrollY: 0,
  });

  if (!canvas.width || !canvas.height) {
    throw new Error(
      "The document could not be rendered on this device. Try again on a larger screen.",
    );
  }

  return canvas;
}

/**
 * The captured page as an image for jsPDF.
 *
 * JPEG, not PNG: jsPDF copies a JPEG into the file as it is, but has to unpack
 * and re-pack a PNG pixel by pixel in JavaScript. For a full-page capture that
 * took many seconds on a phone (and could run it out of memory), and made a
 * PDF several times larger. The capture has a solid white background, so
 * nothing is lost by dropping the transparency.
 */
export function canvasToPdfImage(canvas: HTMLCanvasElement): { data: string; format: "JPEG" } {
  return { data: canvas.toDataURL("image/jpeg", 0.92), format: "JPEG" };
}

export { savePdf } from "./saveFile";
