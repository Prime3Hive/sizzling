import { TriangleAlert } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { stockQty, type ShortLine } from "@/lib/stockShortfall";

/**
 * Asked every time an invoice would take an item below zero. Selling it is
 * allowed (when Inventory > Settings allows negative stock), but the person
 * sees what goes negative, and by how much, before it does.
 */
export function StockShortfallDialog({ short, allowed, onConfirm, onCancel }: {
  /** The items that would go below zero; null or empty keeps the dialog closed. */
  short: ShortLine[] | null;
  /** Inventory > Settings > Allow negative stock. */
  allowed: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const open = !!short && short.length > 0;
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <TriangleAlert className="h-5 w-5 shrink-0 text-amber-600" aria-hidden />
            {short && short.length === 1 ? "This sells more than is in stock" : "These sell more than is in stock"}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm text-muted-foreground">
              <ul className="divide-y rounded-lg border text-foreground">
                {(short ?? []).map((s) => (
                  <li key={s.product_id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-semibold">{s.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {stockQty(s.onHand)} in stock · selling {stockQty(s.selling)}
                      </span>
                    </span>
                    <span className="shrink-0 font-bold tabular-nums text-destructive">{stockQty(s.after)}</span>
                  </li>
                ))}
              </ul>
              {allowed ? (
                <p>
                  If you go on, stock for {short && short.length === 1 ? "this item" : "these items"} will show below
                  zero until production is received. Record the production soon so the figures come right.
                </p>
              ) : (
                <p>
                  Selling below zero is switched off, so this invoice will be refused. Reduce the quantity, receive
                  the production first, or switch on <strong>Allow negative stock</strong> in Inventory settings.
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Go back</AlertDialogCancel>
          {allowed && <AlertDialogAction onClick={onConfirm}>Sell anyway</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
