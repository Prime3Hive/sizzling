import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Download, FileX2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import InvoicePrintView from "@/components/invoices/InvoicePrintView";
import { type Invoice, type InvoiceItem } from "@/types/invoices";
import { DEFAULT_SELLER, sellerFromRow } from "@/lib/company";
import { formatDate } from "@/lib/dates";
import { balanceDue, invoiceDueDate } from "@/lib/invoiceAgeing";
import { formatNairaCompact } from "@/lib/currency";

// The customer's view of one invoice or quotation, opened from a secure link
// (/i/<token>). No sign-in. The page asks the database for the document the
// token belongs to and nothing else: get_shared_invoice returns only what a
// customer should see, and an unknown, expired or revoked token returns nothing.

interface Shared {
  invoice: Invoice;
  seller: ReturnType<typeof sellerFromRow>;
  expiresAt: string | null;
}

export default function SharedInvoice() {
  const { token = "" } = useParams<{ token: string }>();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  // Keep these pages out of search results.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);

  const { data, isLoading } = useQuery<Shared | null>({
    queryKey: ["shared-invoice", token],
    enabled: token.length >= 32,
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      const { data: payload, error } = await (supabase as any).rpc("get_shared_invoice", { p_token: token });
      if (error || !payload?.invoice) return null;
      const items = (payload.items ?? []) as InvoiceItem[];
      return {
        invoice: { ...payload.invoice, items } as Invoice,
        seller: sellerFromRow(payload.seller, DEFAULT_SELLER),
        expiresAt: payload.expires_at ?? null,
      };
    },
  });

  useEffect(() => {
    if (data?.invoice) {
      document.title = `${data.invoice.status === "quotation" ? "Quotation" : "Invoice"} ${data.invoice.invoice_number ?? data.invoice.quotation_number}`;
    }
  }, [data?.invoice]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground" role="status">
        <Loader2 className="h-5 w-5 mr-2 animate-spin" /> Loading
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-sm text-center space-y-2">
          <FileX2 className="h-10 w-10 mx-auto text-muted-foreground" aria-hidden />
          <h1 className="text-lg font-semibold">This link is not available</h1>
          <p className="text-sm text-muted-foreground">
            It may have expired or been withdrawn. Ask the person who sent it for a new link.
          </p>
        </div>
      </div>
    );
  }

  const { invoice, seller } = data;
  const isQuote = invoice.status === "quotation";
  const cancelled = invoice.status === "cancelled";
  const owed = balanceDue(invoice);

  const download = async () => {
    setDownloading(true);
    setDownloadError("");
    try {
      const { downloadInvoicePdf } = await import("@/lib/invoicePdf");
      await downloadInvoicePdf(invoice, invoice.items ?? [], { seller });
    } catch {
      setDownloadError("The PDF could not be made. Try again.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/40 py-4 sm:py-8 px-2 sm:px-4">
      <div className="mx-auto max-w-[820px] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              {isQuote ? "Quotation" : "Invoice"} {invoice.invoice_number ?? invoice.quotation_number} from {seller.name}
            </p>
            <p className="text-sm text-muted-foreground">
              {cancelled ? "This document has been cancelled."
                : isQuote ? (invoice.valid_until ? `Valid until ${formatDate(invoice.valid_until)}.` : "A quotation, not a request for payment.")
                : owed <= 0 ? "Paid in full. Thank you."
                : `${formatNairaCompact(owed)} due by ${formatDate(invoiceDueDate(invoice))}.`}
            </p>
          </div>
          <Button onClick={download} disabled={downloading}>
            {downloading ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
            Download PDF
          </Button>
        </div>
        {downloadError && <p className="text-sm text-destructive" role="alert">{downloadError}</p>}

        {/* The document is laid out at A4 width; on a phone it scrolls sideways. */}
        <div className="overflow-x-auto rounded-lg border bg-white shadow-sm">
          <div style={{ width: 794, margin: "0 auto" }}>
            <InvoicePrintView invoice={invoice} seller={seller} />
          </div>
        </div>

        <p className="text-center text-xs text-muted-foreground">
          This is a private link to one document. Do not share it with anyone who should not see it.
        </p>
      </div>
    </div>
  );
}
