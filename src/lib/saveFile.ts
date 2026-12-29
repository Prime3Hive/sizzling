// ─────────────────────────────────────────────────────────────────────────────
// The one way a file made in the browser (PDF, Excel, CSV, Word, JSON) or
// fetched from storage reaches the person's device.
//
// On a desktop and on Android a hidden <a download> click does it. On an
// iPhone or iPad that is not enough:
//
//  1. Every export waits first (the audit-log call, then the PDF or Excel
//     library). By the time the file exists the tap is long over, and iOS only
//     reliably honours a download that starts inside a tap.
//  2. Installed to the home screen, the portal has no download manager at all:
//     a blob link opens a viewer with no way back, or does nothing.
//
// So there the file is held, and a sheet (<FileReady />) says it is ready. The
// button on that sheet is a fresh tap, which is allowed to open the system
// share sheet (Save to Files, WhatsApp, Mail, Print) or start the download.
// ─────────────────────────────────────────────────────────────────────────────

export interface PendingFile {
  blob: Blob;
  name: string;
  url: string;
}

let pending: PendingFile | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** For <FileReady />: the file waiting for a tap, if any. */
export function subscribePendingFile(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
export const getPendingFile = () => pending;

/** Long enough for iOS to ask "Download?" and for the person to answer. */
const REVOKE_AFTER_MS = 120_000;
const revokeLater = (url: string) => window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);

export function clearPendingFile(): void {
  if (!pending) return;
  revokeLater(pending.url);
  pending = null;
  emit();
}

/** iPhone, iPod, or an iPad (which calls itself a Mac but has a touch screen). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** Opened from the home screen, with no browser bar or download manager. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches === true
    || (navigator as { standalone?: boolean }).standalone === true;
}

/** Click a hidden link. Must run inside a tap on iOS. */
export function downloadUrl(url: string, name: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Hand a file to the person. Returns 'downloaded' when the browser took it
 * straight away, or 'ready' when a sheet is now asking them to tap Save.
 */
export function saveFile(blob: Blob, name: string): 'downloaded' | 'ready' {
  const url = URL.createObjectURL(blob);
  if (isIos() && listeners.size > 0) {
    if (pending) revokeLater(pending.url);
    pending = { blob, name, url };
    emit();
    return 'ready';
  }
  downloadUrl(url, name);
  revokeLater(url);
  return 'downloaded';
}

/** Save a jsPDF document. */
export function savePdf(doc: { output: (type: 'blob') => Blob }, name: string): 'downloaded' | 'ready' {
  return saveFile(doc.output('blob'), name);
}

/**
 * Open an address in a new tab. After a wait (a signed link from storage, say)
 * a phone treats window.open as a pop-up and blocks it; then go there in this
 * tab instead of doing nothing.
 */
export function openUrl(url: string): void {
  const w = window.open(url, '_blank');
  if (!w) window.location.href = url;
}

/** Reject if `work` has not settled within `ms`. */
export function withTimeout<T>(work: PromiseLike<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(work).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
