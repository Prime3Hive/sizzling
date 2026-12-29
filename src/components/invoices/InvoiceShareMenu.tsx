import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Braces, Download, Link2, Link2Off, Loader2, Mail, MessageCircle, Share2, UserRound } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { useSeller } from "@/hooks/useSeller";
import { fetchInvoiceItems } from "@/hooks/useInvoiceItems";
import { type Invoice } from "@/types/invoices";
import {
  createShareLink, invoiceAppUrl, logInvoiceSend, mailtoUrl, revokeInvoiceLinks, shareMessage, sharedInvoiceUrl, shareSubject,
  whatsappNumber, whatsappUrl, type SendChannel,
} from "@/lib/invoiceShare";

interface Props {
  invoice: Invoice;
  /** The button that opens the menu; a "Share" button when left out. */
  trigger?: ReactNode;
  align?: "start" | "end";
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page that is not on https.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/**
 * Everything that sends an invoice somewhere: its own link, a secure link for
 * the customer, WhatsApp, email, the PDF and the structured data file.
 */
export default function InvoiceShareMenu({ invoice, trigger, align = "end" }: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const seller = useSeller();
  const [busy, setBusy] = useState<string | null>(null);

  const number = invoice.invoice_number ?? invoice.quotation_number;
  const cancelled = invoice.status === "cancelled";
  const fail = (title: string, e: any) => toast({ title, description: e?.message ?? String(e), variant: "destructive" });

  const copyStaffLink = async () => {
    const ok = await copyText(invoiceAppUrl(invoice.id, window.location.origin));
    toast(ok
      ? { title: "Link copied", description: "It opens this document for anyone signed in to the portal." }
      : { title: "Could not copy the link", variant: "destructive" });
  };

  /** A new customer link, and a record that it was sent. */
  const send = async (channel: SendChannel, recipient: string | null) => {
    const link = await createShareLink(invoice.id);
    const url = sharedInvoiceUrl(link.token, window.location.origin);
    await logInvoiceSend({ invoiceId: invoice.id, channel, recipient, linkId: link.linkId, userId: user?.id });
    return url;
  };

  const copyCustomerLink = async () => {
    setBusy("link");
    try {
      const url = await send("link", null);
      const ok = await copyText(url);
      toast(ok
        ? { title: "Customer link copied", description: "Anyone with the link can view this document, and only this one, for 30 days." }
        : { title: "Link created", description: url });
    } catch (e) { fail("Could not create the link", e); } finally { setBusy(null); }
  };

  const shareWhatsApp = async () => {
    // Opened before the wait, or the browser treats it as a pop-up and blocks it.
    const win = window.open("", "_blank");
    setBusy("whatsapp");
    try {
      const url = await send("whatsapp", whatsappNumber(invoice.customer_phone) || invoice.customer_phone || null);
      const target = whatsappUrl(invoice.customer_phone, shareMessage(invoice, url, seller.name));
      if (win) win.location.href = target; else window.location.href = target;
      if (!whatsappNumber(invoice.customer_phone)) {
        toast({ title: "No WhatsApp number on this document", description: "Choose the chat in WhatsApp." });
      }
    } catch (e) { win?.close(); fail("Could not share on WhatsApp", e); } finally { setBusy(null); }
  };

  const shareEmail = async () => {
    setBusy("email");
    try {
      const url = await send("email", invoice.customer_email ?? null);
      window.location.href = mailtoUrl(invoice.customer_email, shareSubject(invoice, seller.name), shareMessage(invoice, url, seller.name));
      if (!invoice.customer_email) {
        toast({ title: "No email address on this document", description: "Add the address in your email app." });
      }
    } catch (e) { fail("Could not start the email", e); } finally { setBusy(null); }
  };

  const withdrawLinks = async () => {
    setBusy("revoke");
    try {
      const n = await revokeInvoiceLinks(invoice.id);
      toast(n > 0
        ? { title: `${n} customer link${n === 1 ? "" : "s"} withdrawn`, description: "Anyone opening one now sees that it is no longer available." }
        : { title: "No customer links to withdraw" });
    } catch (e) { fail("Could not withdraw the links", e); } finally { setBusy(null); }
  };

  const downloadPdf = async () => {
    setBusy("pdf");
    try {
      const { downloadInvoicePdf } = await import("@/lib/invoicePdf");
      // From the list, the lines have not been fetched yet.
      await downloadInvoicePdf(invoice, invoice.items ?? await fetchInvoiceItems(invoice.id), { seller });
    } catch (e) { fail("Could not make the PDF", e); } finally { setBusy(null); }
  };

  const downloadData = async () => {
    setBusy("json");
    try {
      const { exportInvoiceStructured, downloadStructuredInvoice } = await import("@/lib/invoiceStructuredExport");
      const data = exportInvoiceStructured(invoice, invoice.items ?? await fetchInvoiceItems(invoice.id), seller);
      downloadStructuredInvoice(data);
      const { missing } = data.validation;
      toast(missing.length
        ? { title: `Data downloaded with ${missing.length} required field${missing.length === 1 ? "" : "s"} missing`, description: missing.map((m) => m.message).join(" ") }
        : { title: "Data downloaded", description: `${number}.json has the portal's structured export of this document.` });
    } catch (e) { fail("Could not export the data", e); } finally { setBusy(null); }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button variant="outline" disabled={!!busy}>
            {busy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Share2 className="h-4 w-4 mr-1.5" />}
            Share
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-60">
        <DropdownMenuLabel className="text-xs text-muted-foreground">{number}</DropdownMenuLabel>
        <DropdownMenuItem onClick={copyStaffLink}>
          <Link2 className="mr-2 h-4 w-4" />Copy link
        </DropdownMenuItem>
        {!cancelled && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Send to the customer</DropdownMenuLabel>
            <DropdownMenuItem onClick={shareWhatsApp} disabled={!!busy}>
              <MessageCircle className="mr-2 h-4 w-4" />Share on WhatsApp
            </DropdownMenuItem>
            <DropdownMenuItem onClick={shareEmail} disabled={!!busy}>
              <Mail className="mr-2 h-4 w-4" />Email
            </DropdownMenuItem>
            <DropdownMenuItem onClick={copyCustomerLink} disabled={!!busy}>
              <UserRound className="mr-2 h-4 w-4" />Copy customer link
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onClick={withdrawLinks} disabled={!!busy}>
          <Link2Off className="mr-2 h-4 w-4" />Withdraw customer links
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={downloadPdf} disabled={!!busy}>
          <Download className="mr-2 h-4 w-4" />Download PDF
        </DropdownMenuItem>
        <DropdownMenuItem onClick={downloadData} disabled={!!busy}>
          <Braces className="mr-2 h-4 w-4" />Download data (JSON)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
