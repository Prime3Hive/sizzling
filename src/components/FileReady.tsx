import { useMemo, useSyncExternalStore } from 'react';
import { Download, ExternalLink, FileCheck2, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import {
  clearPendingFile, downloadUrl, getPendingFile, isStandalone, openUrl, subscribePendingFile,
} from '@/lib/saveFile';

const sizeOf = (bytes: number) =>
  bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * On an iPhone or iPad a file made in the page cannot download itself; it
 * needs a tap (see lib/saveFile.ts). This sheet is that tap: it appears when a
 * file is ready and hands it to the system share sheet or the browser.
 */
export default function FileReady() {
  const file = useSyncExternalStore(subscribePendingFile, getPendingFile, () => null);
  const { toast } = useToast();

  const shareable = useMemo(() => {
    if (!file || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return null;
    try {
      const f = new File([file.blob], file.name, { type: file.blob.type || 'application/octet-stream' });
      return navigator.canShare({ files: [f] }) ? f : null;
    } catch {
      return null;
    }
  }, [file]);

  if (!file) return null;
  const standalone = isStandalone();

  const share = async () => {
    if (!shareable) return;
    try {
      await navigator.share({ files: [shareable], title: file.name });
      clearPendingFile();
    } catch (err) {
      // Closing the share sheet is not a failure; the file stays ready.
      if ((err as DOMException)?.name === 'AbortError') return;
      console.error('Share failed', err);
      toast({ title: 'Could not open the share sheet', description: 'Try Download.', variant: 'destructive' });
    }
  };

  const download = () => {
    downloadUrl(file.url, file.name);
    clearPendingFile();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) clearPendingFile(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileCheck2 className="h-5 w-5 shrink-0 text-success" aria-hidden />
            Your file is ready
          </DialogTitle>
          <DialogDescription className="break-all pb-1">
            {file.name} · {sizeOf(file.blob.size)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {/* Installed to the home screen there is no browser to download into
              or open a tab in: the share sheet is the only way out. */}
          {!standalone && (
            <Button variant="ghost" onClick={() => openUrl(file.url)}>
              <ExternalLink className="mr-2 h-4 w-4" aria-hidden />Open
            </Button>
          )}
          {(!standalone || !shareable) && (
            <Button variant={shareable ? 'outline' : 'default'} onClick={download}>
              <Download className="mr-2 h-4 w-4" aria-hidden />Download
            </Button>
          )}
          {shareable && (
            <Button onClick={share}>
              <Share2 className="mr-2 h-4 w-4" aria-hidden />Save or share
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
