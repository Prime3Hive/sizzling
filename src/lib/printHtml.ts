// Print a piece of HTML as its own document.
//
// The old way opened a tab, called print() and closed the tab at once. On a
// desktop print() blocks until the dialog is dismissed, so that worked. On
// Android it returns immediately, so the tab was closed before the print
// preview appeared; and where the tab could not be opened at all (the portal
// installed to a home screen), nothing happened.
//
// Here the tab is closed only after printing has finished, and when no tab can
// be opened the document is printed from a hidden frame in this page.

export interface PrintOptions {
  title: string;
  /** CSS for the printed document. */
  styles?: string;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Wait for the document's images (the logo), but never for long. */
function imagesReady(doc: Document): Promise<void> {
  const waiting = Array.from(doc.images)
    .filter((img) => !img.complete)
    .map((img) => new Promise<void>((done) => {
      img.addEventListener('load', () => done(), { once: true });
      img.addEventListener('error', () => done(), { once: true });
    }));
  return Promise.race([
    Promise.all(waiting).then(() => undefined),
    new Promise<void>((done) => setTimeout(done, 1500)),
  ]);
}

/**
 * Print `bodyHtml`. Call it directly from a click or tap.
 * Returns false if the device gave no way to print.
 */
export function printHtml(bodyHtml: string, { title, styles = '' }: PrintOptions): boolean {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><base href="${window.location.origin}/">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${escapeHtml(title)}</title><style>${styles}</style></head><body>${bodyHtml}</body></html>`;

  const win = window.open('', '_blank');
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    // Close the tab when printing is over, not before it has started.
    win.addEventListener('afterprint', () => win.close());
    imagesReady(win.document).then(() => {
      win.focus();
      win.print();
    });
    return true;
  }

  // No new tab (pop-up blocked, or running as an installed app).
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const target = frame.contentWindow;
  if (!target) { frame.remove(); return false; }
  target.document.open();
  target.document.write(html);
  target.document.close();
  const cleanUp = () => window.setTimeout(() => frame.remove(), 1000);
  target.addEventListener('afterprint', cleanUp);
  // Some phones never report the end of printing.
  window.setTimeout(() => frame.remove(), 5 * 60_000);
  imagesReady(target.document).then(() => {
    target.focus();
    target.print();
  });
  return true;
}
