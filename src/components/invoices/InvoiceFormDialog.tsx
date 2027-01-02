import { DateInput } from "@/components/ui/date-input";
import { plural } from "@/lib/utils";
import { useState, useEffect, useCallback, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRoles } from "@/hooks/useRoles";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Plus, Trash2, ShoppingCart, CalendarDays, Users, Building2, Truck, Package, FileText, FileCheck } from "lucide-react";
import {
  type Invoice, type InvoiceFormData, type InvoiceFormItem, type InvoiceType,
  type InvoiceDocumentKind, type InvoiceLineType,
  makeBlankItem, DEFAULT_TERMS, UNITS, PAYMENT_TERMS,
} from "@/types/invoices";
import { formatNairaCompact } from "@/lib/currency";
import CustomerPicker, { type CustomerRecord, WALK_IN } from "./CustomerPicker";
import BankAccountPicker, { type BankAccount } from "./BankAccountPicker";
import { todayLagos } from "@/lib/dates";
import { computeInvoiceTotals, lineTotals, toNaira, LINE_TYPE_LABELS } from "@/lib/invoiceTotals";
import { dateOrderProblems, daysBetween, dueDateFor } from "@/lib/invoiceAgeing";
import { issueInvoice } from "@/lib/invoiceIssue";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useInventorySettings } from "@/hooks/useInventorySettings";
import { fetchOnHand, findStockShortfall, stockQty, type ShortLine } from "@/lib/stockShortfall";
import { StockShortfallDialog } from "./StockShortfallDialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingInvoice?: Invoice | null;
  /** Start a new document with this one's customer, lines and charges. */
  copyFrom?: Invoice | null;
  defaultType?: InvoiceType;
  /** Start on a quotation or an invoice; the user can still switch. */
  defaultKind?: InvoiceDocumentKind;
}

const TYPE_CONFIGS = {
  daily_sales: {
    label: "Daily sales",
    icon: ShoppingCart,
    description: "Regular sales, with items picked from inventory",
    accentColor: "bg-blue-50 border-blue-200 text-blue-700",
  },
  event: {
    label: "Event",
    icon: CalendarDays,
    description: "Events and catering, with packages and waiters",
    accentColor: "bg-purple-50 border-purple-200 text-purple-700",
  },
};

const KIND_CONFIGS: Record<InvoiceDocumentKind, { label: string; icon: typeof FileText; description: string }> = {
  quotation: {
    label: "Quotation",
    icon: FileText,
    description: "A price offer. Nothing is posted until it is converted to an invoice.",
  },
  invoice: {
    label: "Invoice",
    icon: FileCheck,
    description: "Issued straight away with an invoice number. It can be edited until it is paid.",
  },
};

/** "New daily sales invoice", "Edit event quotation". */
const formTitle = (kind: InvoiceDocumentKind, type: InvoiceType, editing: boolean) =>
  `${editing ? "Edit" : "New"} ${type === "event" ? "event" : "daily sales"} ${kind}`;

/** True when the database has no column the form tried to write (migration not applied). */
const isMissingColumn = (e: any) =>
  e?.code === "PGRST204" || e?.code === "42703" || /column .* does not exist|could not find the '.*' column/i.test(e?.message ?? "");

function toNum(val: string) {
  const n = parseFloat(val);
  return isNaN(n) ? 0 : n;
}

const blankForm = (type: InvoiceType): InvoiceFormData => ({
  invoice_type: type,
  customer_name: "Walk-in Customer",
  customer_email: "",
  customer_phone: "",
  customer_address: "",
  customer_tin: "",
  event_name: "",
  event_date: "",
  event_venue: "",
  number_of_guests: "",
  issue_date: todayLagos(),
  valid_until: "",
  payment_terms_days: "0",
  due_date: todayLagos(),
  discount_percent: "0",
  tax_percent: "7.5", // statutory VAT rate (VAT Act, Finance Act 2019)
  service_charge_percent: "0",
  waiter_required: false,
  number_of_waiters: "",
  cost_per_waiter: "",
  notes: "",
  terms: DEFAULT_TERMS,
  account_name: "",
  account_number: "",
  bank_name: "",
});

export default function InvoiceFormDialog({ open, onOpenChange, editingInvoice, copyFrom, defaultType, defaultKind }: Props) {
  const { user } = useAuth();
  const { isAdmin } = useRoles();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<"type-select" | "form">(
    editingInvoice || copyFrom || defaultType ? "form" : "type-select"
  );
  const [selectedType, setSelectedType] = useState<InvoiceType>(
    editingInvoice?.invoice_type ?? copyFrom?.invoice_type ?? defaultType ?? "daily_sales"
  );
  // What is being saved. An existing document keeps what it is.
  const [docKind, setDocKind] = useState<InvoiceDocumentKind>(defaultKind ?? "quotation");
  const [form, setForm] = useState<InvoiceFormData>(blankForm(selectedType));
  const [items, setItems] = useState<InvoiceFormItem[]>([makeBlankItem()]);
  const [saving, setSaving] = useState(false);
  // Why a paid invoice is being edited (asked of an admin; kept on record).
  const [editReason, setEditReason] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord>(WALK_IN);
  const [selectedBankId, setSelectedBankId] = useState<string>("");

  // Products for daily sales inventory selection — sellable items only
  const { data: products = [] } = useQuery({
    queryKey: ["products-for-invoice"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("id, name, price, category, sku, item_type")
        .order("name");
      if (error) throw error;
      // Only sellable items are invoiceable (treat missing item_type as sellable)
      return (data ?? []).filter((p: any) => (p.item_type ?? "sellable") === "sellable");
    },
    enabled: open,
  });

  // What is in stock, to show beside each item in the list. Items that have
  // never been stocked have no figure. The check before issuing reads stock
  // again, so a figure that has gone stale here cannot let a sale through.
  const { data: stockOnHand } = useQuery({
    queryKey: ["invoice-stock-on-hand", products.length],
    queryFn: () => fetchOnHand(products.map((p: any) => p.id)),
    enabled: open && products.length > 0,
    staleTime: 30_000,
  });
  const { settings: invSettings } = useInventorySettings();
  // The items about to go below zero, while the person is being asked.
  const [shortfall, setShortfall] = useState<ShortLine[] | null>(null);

  // Populate the form from the document being edited, or from one being
  // copied to a new document (a cancelled invoice raised again).
  useEffect(() => {
    const source = editingInvoice ?? copyFrom ?? null;
    if (source) {
      setSelectedType(source.invoice_type);
      setDocKind(editingInvoice ? (source.status === "invoice" ? "invoice" : "quotation") : defaultKind ?? "quotation");
      setStep("form");
      // Restore the customer picker state from the invoice being edited
      const editName = source.customer_name ?? "";
      const isWalkIn = !editName || editName.toLowerCase() === "walk-in customer";
      setSelectedCustomer(
        isWalkIn
          ? WALK_IN
          : {
              id: `__edit__${source.id}`,
              name: editName,
              email: source.customer_email ?? "",
              phone: source.customer_phone ?? "",
              address: source.customer_address ?? "",
              source: "invoice",
            }
      );
      setForm({
        invoice_type: source.invoice_type,
        customer_name: source.customer_name,
        customer_email: source.customer_email ?? "",
        customer_phone: source.customer_phone ?? "",
        customer_address: source.customer_address ?? "",
        customer_tin: source.customer_tin ?? "",
        event_name: source.event_name ?? "",
        event_date: source.event_date ?? "",
        event_venue: source.event_venue ?? "",
        number_of_guests: source.number_of_guests?.toString() ?? "",
        // A copy is a new document: dated today, with a fresh validity.
        issue_date: editingInvoice ? source.issue_date : todayLagos(),
        valid_until: editingInvoice ? source.valid_until ?? "" : "",
        payment_terms_days: String(source.payment_terms_days ?? 0),
        due_date: editingInvoice
          ? source.due_date ?? dueDateFor(source.issue_date, source.payment_terms_days ?? 0)
          : dueDateFor(todayLagos(), source.payment_terms_days ?? 0),
        discount_percent: source.discount_percent.toString(),
        tax_percent: source.tax_percent.toString(),
        service_charge_percent: source.service_charge_percent.toString(),
        waiter_required: source.waiter_required ?? false,
        number_of_waiters: source.number_of_waiters?.toString() ?? "",
        cost_per_waiter: source.cost_per_waiter?.toString() ?? "",
        notes: source.notes ?? "",
        terms: source.terms ?? DEFAULT_TERMS,
        account_name: source.account_name ?? "",
        account_number: source.account_number ?? "",
        bank_name: source.bank_name ?? "",
      });
      setItems(
        source.items?.map((it) => ({
          description: it.description,
          item_details: it.item_details ?? "",
          quantity: it.quantity,
          unit: it.unit,
          unit_price: it.unit_price,
          total_price: it.total_price,
          product_id: it.product_id ?? "",
          sku_id: it.sku_id ?? "",
          line_type: (it.line_type ?? "item") as InvoiceLineType,
          discount_type: it.discount_type === "amount" ? "amount" : "percent",
          discount_value: Number(it.discount_value ?? 0),
        })) ?? [makeBlankItem()]
      );
      // A bank account saved on the document stays on it until another is chosen.
      setSelectedBankId("");
    } else if (defaultType) {
      setSelectedType(defaultType);
      setDocKind(defaultKind ?? "quotation");
      setStep("form");
      setForm(blankForm(defaultType));
      setItems([makeBlankItem()]);
    } else if (open) {
      setDocKind(defaultKind ?? "quotation");
    }
    setEditReason("");
  }, [editingInvoice, copyFrom, defaultType, defaultKind, open]);

  // Reset when dialog closes — capture selectedType in a ref to avoid stale closure
  const selectedTypeRef = useRef(selectedType);
  useEffect(() => { selectedTypeRef.current = selectedType; }, [selectedType]);

  useEffect(() => {
    if (!open) {
      const type = selectedTypeRef.current;
      setTimeout(() => {
        setStep(defaultType || editingInvoice || copyFrom ? "form" : "type-select");
        setForm(blankForm(type));
        setItems([makeBlankItem()]);
        setSelectedCustomer(WALK_IN);
        setSelectedBankId("");
      }, 300);
    }
  }, [open]);

  const setField = useCallback(
    <K extends keyof InvoiceFormData>(k: K, v: InvoiceFormData[K]) =>
      setForm((f) => ({ ...f, [k]: v })),
    []
  );

  const handleCustomerSelect = useCallback((customer: CustomerRecord) => {
    setSelectedCustomer(customer);
    setForm((f) => ({
      ...f,
      customer_name: customer.name || "",
      customer_email: customer.email,
      customer_phone: customer.phone,
      customer_address: customer.address,
      // A customer record brings its TIN and payment terms with it.
      ...(customer.customerId ? {
        customer_tin: customer.tin || f.customer_tin,
        payment_terms_days: String(customer.paymentTermsDays ?? 0),
        due_date: f.issue_date ? dueDateFor(f.issue_date, String(customer.paymentTermsDays ?? 0)) : f.due_date,
      } : {}),
    }));
  }, []);

  const handleBankSelect = useCallback((account: BankAccount | null) => {
    setSelectedBankId(account?.id ?? "");
    setForm((f) => ({
      ...f,
      bank_name:      account?.bank_name      ?? "",
      account_number: account?.account_number ?? "",
      account_name:   account?.account_name   ?? "",
    }));
  }, []);

  // Item management
  const setItemField = (idx: number, field: keyof InvoiceFormItem, value: string | number) => {
    setItems((prev) => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: value };
      // total_price is the line's net: quantity x price, less its own discount.
      updated[idx].total_price = toNaira(lineTotals(updated[idx]).netMinor);
      return updated;
    });
  };

  const applyProduct = (idx: number, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    setItems((prev) => {
      const updated = [...prev];
      updated[idx] = {
        ...updated[idx],
        product_id: productId,
        description: product.name,
        unit_price: product.price ?? 0,
        unit: "pcs",
      };
      updated[idx].total_price = toNaira(lineTotals(updated[idx]).netMinor);
      return updated;
    });
  };

  const addItem = (lineType: InvoiceLineType = "item") => setItems((prev) => [...prev, makeBlankItem(lineType)]);

  // Dates: the due date follows the issue date and the payment terms until it
  // is typed by hand; typing it sets the terms to match.
  const setIssueDate = (v: string) =>
    setForm((f) => ({ ...f, issue_date: v, due_date: v ? dueDateFor(v, f.payment_terms_days) : f.due_date }));
  const setTerms = (v: string) =>
    setForm((f) => ({ ...f, payment_terms_days: v, due_date: f.issue_date ? dueDateFor(f.issue_date, v) : f.due_date }));
  const setDueDate = (v: string) =>
    setForm((f) => ({
      ...f,
      due_date: v,
      payment_terms_days: v && f.issue_date && v >= f.issue_date ? String(daysBetween(f.issue_date, v)) : f.payment_terms_days,
    }));
  const removeItem = (idx: number) =>
    setItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));

  // Totals
  // Waiters are a pass-through charge: excluded from discount, service charge and VAT.
  // VAT applies to all charges (main amount + service charge), except waiters.
  // Delivery and packaging lines carry VAT but take no document discount or
  // service charge. All of it is worked out in whole kobo by one shared
  // function (src/lib/invoiceTotals.ts), the same one the print view and PDF use.
  const waiterTotal = form.waiter_required
    ? toNaira(Math.round(toNum(form.number_of_waiters) * toNum(form.cost_per_waiter) * 100))
    : 0;
  const liveLines = items.filter((it) => it.description.trim());
  const totals = computeInvoiceTotals({
    lines: liveLines,
    discountPercent: form.discount_percent,
    serviceChargePercent: selectedType === "event" ? form.service_charge_percent : 0,
    taxPercent: form.tax_percent,
    waiterTotal,
  });
  const itemsSubtotal = toNaira(totals.itemsNetMinor);
  const discountAmt = toNaira(totals.docDiscountMinor);
  const serviceAmt = toNaira(totals.serviceChargeMinor);
  const taxAmt = toNaira(totals.taxMinor);
  const subtotal = toNaira(totals.subtotalMinor);         // stored subtotal: items + charges + waiters
  const total = toNaira(totals.totalMinor);
  const usesLineExtras = liveLines.some((it) => it.line_type !== "item" || Number(it.discount_value) > 0);
  const isIssuing = !editingInvoice && docKind === "invoice";
  // An issued invoice being edited: saved through edit_issued_invoice(), which
  // re-posts its ledger entry and stock in the same step.
  const editingIssued = editingInvoice?.status === "invoice";
  const editingPaid = editingIssued && editingInvoice?.payment_status === "paid";
  const asInvoice = isIssuing || editingIssued;
  const dateProblems = dateOrderProblems({
    kind: asInvoice ? "invoice" : "quotation",
    issue_date: form.issue_date, due_date: form.due_date, valid_until: form.valid_until,
  });

  const handleTypeSelect = (type: InvoiceType) => {
    setSelectedType(type);
    setForm(blankForm(type));
    setItems([makeBlankItem()]);
    setSelectedCustomer(WALK_IN);
    setSelectedBankId("");
    setStep("form");
  };

  const handleSubmit = async (stockConfirmed = false) => {
    if (!user) return;
    // A cancelled document is locked (in the database as well). A paid invoice
    // needs an admin's reason or an approved request; the database decides.
    if (editingInvoice?.status === "cancelled") {
      toast({ title: "A cancelled document cannot be edited", description: "Copy it to a new document instead.", variant: "destructive" });
      return;
    }
    if (editingPaid && isAdmin && editReason.trim().length < 10) {
      toast({ title: "Say why this paid invoice is being edited", description: "At least 10 characters. It is kept on record.", variant: "destructive" });
      return;
    }
    if (!form.customer_name.trim()) {
      toast({ title: "Customer name is required", variant: "destructive" });
      return;
    }
    // An event is always for someone we must be able to reach (the database
    // enforces the same on quotations and invoices).
    if (form.invoice_type === "event") {
      if (/^\s*walk[\s-]*in/i.test(form.customer_name)) {
        toast({ title: "Name the customer", description: "An event quotation or invoice needs the customer's name, not Walk-in.", variant: "destructive" });
        return;
      }
      if (form.customer_phone.replace(/\D/g, "").length < 7) {
        toast({ title: "Add the customer's phone number", description: "It is needed on event quotations and invoices.", variant: "destructive" });
        return;
      }
    }
    if (items.every((it) => !it.description.trim())) {
      toast({ title: "Add at least one line item", variant: "destructive" });
      return;
    }
    if (dateProblems.length > 0) {
      toast({ title: "Check the dates", description: dateProblems.join(" "), variant: "destructive" });
      return;
    }

    // An invoice takes its items out of stock. If that would leave any of
    // them below zero, ask first, every time. A quotation takes nothing.
    if (asInvoice && !stockConfirmed) {
      try {
        const short = await findStockShortfall(items, editingIssued ? editingInvoice?.items ?? [] : []);
        if (short.length > 0) { setShortfall(short); return; }
      } catch {
        // Stock could not be read. The database still applies its own rule.
      }
    }

    setSaving(true);
    try {
      let quotation_number: string;

      if (editingInvoice) {
        quotation_number = editingInvoice.quotation_number;
      } else {
        const { data: numData, error: numErr } = await supabase.rpc(
          "generate_invoice_number",
          { p_prefix: "QUO" }
        );
        if (numErr) throw numErr;
        quotation_number = numData as string;
      }

      const invoicePayload = {
        user_id: user.id,
        ...(editingInvoice ? {} : { created_by: user.id }),
        updated_by: user.id,
        quotation_number,
        invoice_type: selectedType,
        // Never demote an existing document: an issued invoice must stay an
        // invoice (a DB trigger also enforces this — audit fix B1).
        status: (editingInvoice ? editingInvoice.status : "quotation") as "quotation",
        customer_name: form.customer_name.trim(),
        customer_email: form.customer_email.trim() || null,
        customer_phone: form.customer_phone.trim() || null,
        customer_address: form.customer_address.trim() || null,
        customer_tin: form.customer_tin.trim() || null,
        // Link to the customer record when one was picked and the name was not retyped.
        ...(selectedCustomer.customerId && selectedCustomer.name.trim().toLowerCase() === form.customer_name.trim().toLowerCase()
          ? { customer_id: selectedCustomer.customerId } : {}),
        event_name: selectedType === "event" ? form.event_name.trim() || null : null,
        event_date: selectedType === "event" ? form.event_date || null : null,
        event_venue: selectedType === "event" ? form.event_venue.trim() || null : null,
        number_of_guests:
          selectedType === "event" && form.number_of_guests
            ? parseInt(form.number_of_guests)
            : null,
        subtotal,
        discount_percent: toNum(form.discount_percent),
        discount_amount: discountAmt,
        tax_percent: toNum(form.tax_percent),
        tax_amount: taxAmt,
        service_charge_percent: toNum(form.service_charge_percent),
        service_charge_amount: serviceAmt,
        waiter_required: form.waiter_required,
        number_of_waiters: form.waiter_required && form.number_of_waiters ? parseInt(form.number_of_waiters) : null,
        cost_per_waiter: form.waiter_required && form.cost_per_waiter ? toNum(form.cost_per_waiter) : null,
        waiter_total: waiterTotal,
        total_amount: total,
        issue_date: form.issue_date,
        // Left blank on a new quotation, the database gives it the standard
        // validity (14 days from the issue date).
        valid_until: asInvoice ? null : form.valid_until || null,
        due_date: form.due_date,
        payment_terms_days: Math.max(0, Math.round(toNum(form.payment_terms_days))),
        notes: form.notes.trim() || null,
        terms: form.terms.trim() || null,
        account_name: form.account_name.trim() || null,
        account_number: form.account_number.trim() || null,
        bank_name: form.bank_name.trim() || null,
      };

      let invoiceId: string;
      let oldItemIds: string[] = [];
      const db = supabase as any;

      const lineRows = items
        .filter((it) => it.description.trim())
        .map((it, idx) => ({
          product_id: it.product_id || null,
          sku_id: it.sku_id || null,
          description: it.description.trim(),
          item_details: it.item_details.trim() || null,
          quantity: it.quantity,
          unit: it.unit,
          unit_price: it.unit_price,
          total_price: toNaira(lineTotals(it).netMinor),
          sort_order: idx,
          line_type: it.line_type,
          discount_type: Number(it.discount_value) > 0 ? it.discount_type : null,
          discount_value: Number(it.discount_value) > 0 ? Number(it.discount_value) : 0,
          discount_amount: toNaira(lineTotals(it).discountMinor),
        }));

      // An issued invoice: one database call changes the header and the
      // lines, and re-posts the ledger entry and the stock, or changes nothing.
      if (editingInvoice && editingIssued) {
        const {
          user_id: _u, updated_by: _ub, quotation_number: _q, invoice_type: _ty, status: _s, valid_until: _v,
          ...header
        } = invoicePayload as typeof invoicePayload & { created_by?: string };
        delete (header as { created_by?: string }).created_by;
        const { error } = await db.rpc("edit_issued_invoice", {
          p_invoice_id: editingInvoice.id,
          p_header: header,
          p_items: lineRows,
          p_reason: editReason.trim() || null,
        });
        if (error) {
          throw new Error(error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "")
            ? "Editing an issued invoice needs database migration 20261229100000_invoice_edit_rules."
            : error.message);
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["invoices"] }),
          queryClient.invalidateQueries({ queryKey: ["invoice-items", editingInvoice.id] }),
          queryClient.invalidateQueries({ queryKey: ["invoice-edit-request", editingInvoice.id] }),
          queryClient.invalidateQueries({ queryKey: ["finance-ledger"] }),
        ]);
        toast({ title: "Invoice updated", description: `${editingInvoice.invoice_number ?? quotation_number} saved. Its ledger entry and stock were updated to match.` });
        onOpenChange(false);
        return;
      }

      // Before migration 20261226300000 there is no due_date column: save
      // without it rather than refuse the document.
      const { due_date: _due, payment_terms_days: _terms, ...legacyPayload } = invoicePayload;

      if (editingInvoice) {
        let { error } = await db.from("invoices").update(invoicePayload).eq("id", editingInvoice.id);
        if (error && isMissingColumn(error)) {
          ({ error } = await db.from("invoices").update(legacyPayload).eq("id", editingInvoice.id));
        }
        if (error) throw error;
        invoiceId = editingInvoice.id;

        // Capture existing item IDs before any mutation so we can safely delete them
        // only after the new rows are successfully inserted
        const { data: existingItems } = await supabase
          .from("invoice_items")
          .select("id")
          .eq("invoice_id", invoiceId);
        oldItemIds = (existingItems ?? []).map((r: any) => r.id);
      } else {
        let { data, error } = await db.from("invoices").insert(invoicePayload).select("id").single();
        if (error && isMissingColumn(error)) {
          ({ data, error } = await db.from("invoices").insert(legacyPayload).select("id").single());
        }
        if (error) throw error;
        invoiceId = data.id;
      }

      const itemRows = lineRows.map((row) => ({ invoice_id: invoiceId, ...row }));

      if (itemRows.length > 0) {
        // Insert new rows FIRST — if this fails, old rows are still intact
        let { error: itemErr } = await db.from("invoice_items").insert(itemRows);
        if (itemErr && isMissingColumn(itemErr)) {
          // Before migration 20261226300000. Plain lines save as they always
          // did; a discount or a charge line would lose what makes it one.
          if (usesLineExtras) {
            throw new Error("Line discounts and delivery or packaging lines need database migration 20261226300000_invoicing_inventory_p1. The document was saved without its lines: remove them, or apply the migration, then save again.");
          }
          ({ error: itemErr } = await db.from("invoice_items").insert(
            itemRows.map(({ line_type: _t, discount_type: _d, discount_value: _v, discount_amount: _a, ...row }) => row),
          ));
        }
        if (itemErr) throw itemErr;
      }

      // Only delete old rows after new ones are safely inserted
      if (oldItemIds.length > 0) {
        await supabase.from("invoice_items").delete().in("id", oldItemIds);
      }

      // A new invoice is issued the same way a quotation is converted: saved
      // as a quotation with all its lines, then given its invoice number and
      // status in one update. The ledger and stock triggers fire on that
      // update, and the lines must already be there when they do.
      let invoiceNumber: string | null = null;
      let issueError: string | null = null;
      if (isIssuing) {
        try {
          invoiceNumber = await issueInvoice({ id: invoiceId, invoice_type: selectedType }, user.id);
        } catch (e: any) {
          issueError = e?.message ?? "Unknown error";
        }
      }

      queryClient.invalidateQueries({ queryKey: ["invoice-items", invoiceId] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      if (issueError) {
        toast({
          title: "Saved as a quotation, not yet an invoice",
          description: `${quotation_number} was saved but could not be issued: ${issueError} Open it and choose Convert to invoice to try again.`,
          variant: "destructive",
        });
      } else if (invoiceNumber) {
        toast({ title: "Invoice issued", description: `${invoiceNumber} has been issued.` });
      } else {
        toast({
          title: editingInvoice ? "Quotation updated" : "Quotation created",
          description: `${quotation_number} saved.`,
        });
      }
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: "Could not save", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  // ── What to create ──
  if (step === "type-select") {
    const choice = "flex items-start gap-3 rounded-lg border-2 p-3 text-left transition-colors";
    const on = "border-primary bg-primary/5";
    const off = "border-border hover:bg-muted";
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New document</DialogTitle>
            <DialogDescription>Choose what to create.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 mt-1">
            <div className="space-y-2" role="radiogroup" aria-label="Document">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Document</p>
              {(Object.entries(KIND_CONFIGS) as [InvoiceDocumentKind, typeof KIND_CONFIGS.invoice][]).map(([kind, cfg]) => {
                const KindIcon = cfg.icon;
                return (
                  <button key={kind} type="button" role="radio" aria-checked={docKind === kind}
                    onClick={() => setDocKind(kind)} className={`${choice} w-full ${docKind === kind ? on : off}`}>
                    <KindIcon className="h-5 w-5 mt-0.5 shrink-0" />
                    <span>
                      <span className="block font-semibold">{cfg.label}</span>
                      <span className="block text-xs text-muted-foreground mt-0.5">{cfg.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="space-y-2" role="radiogroup" aria-label="Type">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Type</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.entries(TYPE_CONFIGS) as [InvoiceType, typeof TYPE_CONFIGS.event][]).map(([type, cfg]) => {
                  const TypeIcon = cfg.icon;
                  return (
                    <button key={type} type="button" role="radio" aria-checked={selectedType === type}
                      onClick={() => setSelectedType(type)} className={`${choice} ${selectedType === type ? on : off}`}>
                      <TypeIcon className="h-5 w-5 mt-0.5 shrink-0" />
                      <span>
                        <span className="block font-semibold">{cfg.label}</span>
                        <span className="block text-xs text-muted-foreground mt-0.5">{cfg.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <DialogFooter className="mt-2 gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={() => handleTypeSelect(selectedType)}>Continue</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  // ── Main form ──
  const isEvent = selectedType === "event";
  const config = TYPE_CONFIGS[selectedType];
  const Icon = config.icon;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon className="h-5 w-5" />
            {formTitle(asInvoice ? "invoice" : "quotation", selectedType, !!editingInvoice)}
          </DialogTitle>
          <DialogDescription>
            {editingIssued
              ? "Saving updates the invoice, its ledger entry and its stock together. The invoice number stays the same."
              : isIssuing
              ? "Saving issues the invoice straight away: it gets an invoice number and posts to the ledger. It can be edited until it is paid."
              : "Enter the customer, lines, charges and payment details. A quotation can be edited until it is converted to an invoice."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">

          {/* ── Customer ── */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Customer
              </h3>
              {selectedCustomer.id !== "__walkin__" && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2"
                  onClick={() => handleCustomerSelect(WALK_IN)}
                >
                  Reset to walk-in
                </button>
              )}
            </div>

            {/* Searchable customer picker */}
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Select or search customer</Label>
              <CustomerPicker
                value={selectedCustomer}
                onChange={handleCustomerSelect}
                disabled={saving}
              />
            </div>

            {/* Walk-in: no fields needed */}
            {selectedCustomer.id === "__walkin__" ? (
              <div className="rounded-lg border border-dashed bg-muted/30 p-3 text-sm text-muted-foreground text-center">
                Walk-in customer. No details needed.
              </div>
            ) : (
              /* Any other customer: show editable fields */
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="space-y-1">
                  <Label htmlFor="customer_name">Customer name *</Label>
                  <Input
                    id="customer_name"
                    value={form.customer_name}
                    onChange={(e) => setField("customer_name", e.target.value)}
                    placeholder="Full name or company"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="customer_email">Email</Label>
                  <Input
                    id="customer_email"
                    type="email"
                    value={form.customer_email}
                    onChange={(e) => setField("customer_email", e.target.value)}
                    placeholder="email@example.com"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="customer_phone">Phone</Label>
                  <Input
                    id="customer_phone"
                    value={form.customer_phone}
                    onChange={(e) => setField("customer_phone", e.target.value)}
                    placeholder="+234…"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="customer_address">Address</Label>
                  <Input
                    id="customer_address"
                    value={form.customer_address}
                    onChange={(e) => setField("customer_address", e.target.value)}
                    placeholder="Customer address"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="customer_tin">TIN <span className="text-muted-foreground text-xs">(business customers, for the NRS)</span></Label>
                  <Input
                    id="customer_tin"
                    value={form.customer_tin}
                    onChange={(e) => setField("customer_tin", e.target.value)}
                    placeholder="Tax identification number"
                  />
                </div>
              </div>
            )}
          </section>

          {/* ── Event Details ── */}
          {isEvent && (
            <>
              <Separator />
              <section>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                  Event details
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="event_name">Event name</Label>
                    <Input
                      id="event_name"
                      value={form.event_name}
                      onChange={(e) => setField("event_name", e.target.value)}
                      placeholder="e.g. Wedding Reception"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="event_date">Event date</Label>
                    <DateInput
                      id="event_date"
                      
                      value={form.event_date}
                      onChange={(e) => setField("event_date", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="event_venue">Venue</Label>
                    <Input
                      id="event_venue"
                      value={form.event_venue}
                      onChange={(e) => setField("event_venue", e.target.value)}
                      placeholder="Venue name / address"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="number_of_guests">Number of guests</Label>
                    <Input
                      id="number_of_guests"
                      type="number"
                      min="0"
                      value={form.number_of_guests}
                      onChange={(e) => setField("number_of_guests", e.target.value)}
                      placeholder="0"
                    />
                  </div>
                </div>
              </section>
            </>
          )}

          {/* ── Dates ── */}
          <Separator />
          <section>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
              Dates
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="issue_date">Issue date</Label>
                <DateInput
                  id="issue_date"
                  
                  value={form.issue_date}
                  onChange={(e) => setIssueDate(e.target.value)}
                />
              </div>
              {!asInvoice && (
                <div className="space-y-1">
                  <Label htmlFor="valid_until">Quotation valid until</Label>
                  <DateInput
                    id="valid_until"
                    
                    min={form.issue_date || undefined}
                    value={form.valid_until}
                    onChange={(e) => setField("valid_until", e.target.value)}
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="payment_terms">Payment terms</Label>
                <Select
                  value={PAYMENT_TERMS.some((t) => String(t.days) === form.payment_terms_days) ? form.payment_terms_days : "custom"}
                  onValueChange={(v) => { if (v !== "custom") setTerms(v); }}
                >
                  <SelectTrigger id="payment_terms"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_TERMS.map((t) => (
                      <SelectItem key={t.days} value={String(t.days)}>{t.label}</SelectItem>
                    ))}
                    <SelectItem value="custom">
                      {PAYMENT_TERMS.some((t) => String(t.days) === form.payment_terms_days)
                        ? "Other: set the due date"
                        : plural(Number(form.payment_terms_days), "day")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="due_date">Due date</Label>
                <DateInput
                  id="due_date"
                  
                  min={form.issue_date || undefined}
                  value={form.due_date}
                  onChange={(e) => setDueDate(e.target.value)}
                  aria-invalid={dateProblems.length > 0}
                />
              </div>
            </div>
            {dateProblems.length > 0 ? (
              <p className="mt-2 text-xs text-destructive" role="alert">{dateProblems.join(" ")}</p>
            ) : !asInvoice && (
              <p className="mt-2 text-xs text-muted-foreground">
                When the quotation is converted, the due date is counted again from the invoice date.
              </p>
            )}
          </section>

          {/* ── Line Items ── */}
          <Separator />
          <section>
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {isEvent ? "Services & packages" : "Line items"}
                </h3>
                {isEvent && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Each row is a cost group. List all included items in the &ldquo;Items included&rdquo; field below the description.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => addItem("item")}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> Add row
                </Button>
                <Button variant="outline" size="sm" onClick={() => addItem("delivery")}>
                  <Truck className="h-3.5 w-3.5 mr-1" /> Delivery
                </Button>
                <Button variant="outline" size="sm" onClick={() => addItem("packaging")}>
                  <Package className="h-3.5 w-3.5 mr-1" /> Packaging
                </Button>
              </div>
            </div>

            <div className="space-y-4">
              {items.map((item, idx) => (
                <div key={idx} className="rounded-lg border bg-muted/20 p-3 space-y-2.5">
                  {item.line_type !== "item" && (
                    <p className="text-xs font-semibold text-muted-foreground">
                      {LINE_TYPE_LABELS[item.line_type]} charge
                      <span className="font-normal"> · VAT applies; the document discount does not</span>
                    </p>
                  )}
                  {/* Product picker. On an event invoice too: bottles sold at an event leave stock. */}
                  {item.line_type === "item" && products.length > 0 && (
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Item for sale (search by name)</Label>
                      {/* Only items on the selling list: what is bought (raw
                          materials, packaging) is never sold from here. */}
                      <SearchableSelect
                        title="Items for sale"
                        placeholder="Search items for sale…"
                        value={item.product_id || ""}
                        onChange={(v) => applyProduct(idx, v)}
                        options={products.map((p: any) => {
                          const have = stockOnHand?.get(p.id);
                          const stock = have === undefined ? null : have <= 0 ? (have < 0 ? `${stockQty(have)} in stock` : "out of stock") : `${stockQty(have)} in stock`;
                          return {
                            value: p.id,
                            label: p.name,
                            hint: [formatNairaCompact(p.price ?? 0), p.category, stock].filter(Boolean).join(" · "),
                          };
                        })}
                      />
                    </div>
                  )}

                  {/* Description + price row */}
                  <div className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-12 sm:col-span-5 space-y-1">
                      <Label className="text-xs">
                        {item.line_type !== "item" ? "Description *" : isEvent ? "Package / Service Name *" : "Description *"}
                      </Label>
                      <Input
                        className="h-8 text-xs"
                        value={item.description}
                        onChange={(e) => setItemField(idx, "description", e.target.value)}
                        placeholder={item.line_type === "delivery" ? "e.g. Delivery to Wuse" : item.line_type === "packaging" ? "e.g. Takeaway packs" : isEvent ? "e.g. Full Buffet Package" : "Item description"}
                      />
                    </div>
                    <div className="col-span-4 sm:col-span-2 space-y-1">
                      <Label className="text-xs">Qty</Label>
                      <Input
                        className="h-8 text-xs"
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.quantity}
                        onChange={(e) => setItemField(idx, "quantity", parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="col-span-4 sm:col-span-2 space-y-1">
                      <Label className="text-xs">Unit</Label>
                      <Select
                        value={item.unit}
                        onValueChange={(v) => setItemField(idx, "unit", v)}
                      >
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {UNITS.map((u) => (
                            <SelectItem key={u} value={u}>{u}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="col-span-3 sm:col-span-2 space-y-1">
                      <Label className="text-xs">Unit price (₦)</Label>
                      <Input
                        className="h-8 text-xs"
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.unit_price}
                        onChange={(e) => setItemField(idx, "unit_price", parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="col-span-9 sm:col-span-1 flex items-end justify-between gap-1">
                      <div>
                        <Label className="text-xs text-muted-foreground">Total</Label>
                        <p className="text-xs font-semibold mt-1">{formatNairaCompact(item.total_price)}</p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-9 w-9 md:h-8 md:w-8 text-destructive hover:text-destructive shrink-0"
                        onClick={() => removeItem(idx)}
                        disabled={items.length === 1}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Line discount: a percentage or an amount off this line only */}
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs" htmlFor={`line-disc-${idx}`}>Line discount</Label>
                      <div className="flex gap-1">
                        <Input
                          id={`line-disc-${idx}`}
                          className="h-8 w-24 text-xs"
                          type="number"
                          min="0"
                          max={item.discount_type === "percent" ? 100 : undefined}
                          step="0.01"
                          value={item.discount_value}
                          onChange={(e) => setItemField(idx, "discount_value", Math.max(0, parseFloat(e.target.value) || 0))}
                        />
                        <Select value={item.discount_type} onValueChange={(v) => setItemField(idx, "discount_type", v)}>
                          <SelectTrigger className="h-8 w-20 text-xs" aria-label="Discount as a percentage or an amount">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="percent">%</SelectItem>
                            <SelectItem value="amount">₦</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    {Number(item.discount_value) > 0 && (
                      <p className="pb-1.5 text-xs text-muted-foreground">
                        {formatNairaCompact(toNaira(lineTotals(item).grossMinor))} less {formatNairaCompact(toNaira(lineTotals(item).discountMinor))}
                      </p>
                    )}
                  </div>

                  {/* Items included (event only) — flexible variety field */}
                  {isEvent && item.line_type === "item" && (
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">
                        Items included in this package{" "}
                        <span className="text-muted-foreground/60">(one per line)</span>
                      </Label>
                      <Textarea
                        className="text-xs resize-none"
                        rows={3}
                        value={item.item_details}
                        onChange={(e) => setItemField(idx, "item_details", e.target.value)}
                        placeholder={"Jollof Rice\nFried Rice\nChicken (2 pieces)\nAssorted beef\nFresh fish"}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* ── Waiters (event only) ── */}
          {isEvent && (
            <>
              <Separator />
              <section>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                      Waiter service
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="waiter_toggle" className="text-sm cursor-pointer">
                      {form.waiter_required ? "Waiters included" : "No waiters"}
                    </Label>
                    <Switch
                      id="waiter_toggle"
                      checked={form.waiter_required}
                      onCheckedChange={(v) => setField("waiter_required", v)}
                    />
                  </div>
                </div>

                {form.waiter_required && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-dashed p-3 bg-muted/20">
                    <div className="space-y-1">
                      <Label htmlFor="number_of_waiters">Number of waiters</Label>
                      <Input
                        id="number_of_waiters"
                        type="number"
                        min="1"
                        value={form.number_of_waiters}
                        onChange={(e) => setField("number_of_waiters", e.target.value)}
                        placeholder="e.g. 5"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cost_per_waiter">Cost per waiter (₦)</Label>
                      <Input
                        id="cost_per_waiter"
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.cost_per_waiter}
                        onChange={(e) => setField("cost_per_waiter", e.target.value)}
                        placeholder="e.g. 5000"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Waiter total</Label>
                      <div className="h-10 flex items-center font-semibold text-sm">
                        {formatNairaCompact(waiterTotal)}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          {/* ── Charges & Adjustments ── */}
          <Separator />
          <section>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
              Charges &amp; Adjustments
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label htmlFor="discount_percent">Discount on the whole document (%)</Label>
                <Input
                  id="discount_percent"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={form.discount_percent}
                  onChange={(e) => setField("discount_percent", e.target.value)}
                />
              </div>
              {isEvent && (
                <div className="space-y-1">
                  <Label htmlFor="service_charge_percent">Service charge (%)</Label>
                  <Input
                    id="service_charge_percent"
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={form.service_charge_percent}
                    onChange={(e) => setField("service_charge_percent", e.target.value)}
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="tax_percent">Tax / VAT (%)</Label>
                <Input
                  id="tax_percent"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={form.tax_percent}
                  onChange={(e) => setField("tax_percent", e.target.value)}
                />
              </div>
            </div>

            {/* Live summary */}
            <div className="mt-4 rounded-lg bg-muted p-4 space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Items subtotal</span>
                <span>{formatNairaCompact(itemsSubtotal)}</span>
              </div>
              {totals.lineDiscountMinor > 0 && (
                <p className="text-xs text-muted-foreground">
                  After line discounts of {formatNairaCompact(toNaira(totals.lineDiscountMinor))}
                </p>
              )}
              {discountAmt > 0 && (
                <div className="flex justify-between text-destructive">
                  <span>Discount ({form.discount_percent}%)</span>
                  <span>− {formatNairaCompact(discountAmt)}</span>
                </div>
              )}
              {totals.deliveryMinor > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Delivery</span>
                  <span>{formatNairaCompact(toNaira(totals.deliveryMinor))}</span>
                </div>
              )}
              {totals.packagingMinor > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Packaging</span>
                  <span>{formatNairaCompact(toNaira(totals.packagingMinor))}</span>
                </div>
              )}
              {serviceAmt > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Service charge ({form.service_charge_percent}%)</span>
                  <span>{formatNairaCompact(serviceAmt)}</span>
                </div>
              )}
              {taxAmt > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">VAT ({form.tax_percent}%) on items, service and charges</span>
                  <span>{formatNairaCompact(taxAmt)}</span>
                </div>
              )}
              {waiterTotal > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    Waiters ({form.number_of_waiters} × {formatNairaCompact(toNum(form.cost_per_waiter))})
                    <span className="text-[10px] ml-1 text-muted-foreground/70">VAT-exempt</span>
                  </span>
                  <span>{formatNairaCompact(waiterTotal)}</span>
                </div>
              )}
              <Separator className="my-1" />
              <div className="flex justify-between font-bold text-base">
                <span>Total</span>
                <span>{formatNairaCompact(total)}</span>
              </div>
            </div>
          </section>

          {/* ── Payment Account ── */}
          <Separator />
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Payment account details
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">
              Choose one of the company accounts. It is printed on the document so the customer knows where to pay.
              Accounts are added under Admin, Bank accounts.
            </p>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Bank account</Label>
              <BankAccountPicker
                value={selectedBankId}
                onChange={handleBankSelect}
                disabled={saving}
              />
            </div>

            {/* The account that will print: the one chosen, or the one already saved on this document */}
            {(form.bank_name || form.account_number) && (
              <div className="rounded-lg border bg-muted/30 p-3 space-y-2 text-sm">
                {!selectedBankId && (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Saved on this document. Choose an account above to replace it.</p>
                    <button type="button" className="text-xs underline underline-offset-2 text-muted-foreground hover:text-foreground"
                      onClick={() => handleBankSelect(null)}>
                      Remove
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <p className="text-xs text-muted-foreground mb-0.5">Bank</p>
                    <p className="font-semibold">{form.bank_name}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground mb-0.5">Account number</p>
                    <p className="font-mono font-semibold tracking-wider">{form.account_number}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground mb-0.5">Account name</p>
                    <p className="font-semibold">{form.account_name}</p>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ── Notes & Terms ── */}
          <Separator />
          <section>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
              Notes &amp; Terms
            </h3>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="notes">Notes</Label>
                <Textarea
                  id="notes"
                  value={form.notes}
                  onChange={(e) => setField("notes", e.target.value)}
                  placeholder="Any additional notes for the customer…"
                  rows={2}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="terms">Terms &amp; conditions</Label>
                <Textarea
                  id="terms"
                  value={form.terms}
                  onChange={(e) => setField("terms", e.target.value)}
                  rows={2}
                />
              </div>
            </div>
          </section>
        </div>

        {editingPaid && isAdmin && (
          <div className="mt-4 space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/40">
            <Label htmlFor="edit-reason">Why this paid invoice is being edited</Label>
            <Textarea id="edit-reason" value={editReason} onChange={(e) => setEditReason(e.target.value)} rows={2}
              placeholder="Kept on record with your name and the time." className="bg-background" />
          </div>
        )}

        <DialogFooter className="mt-4 gap-2">
          {!defaultType && !editingInvoice && !copyFrom && (
            <Button variant="ghost" onClick={() => setStep("type-select")}>
              Back
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => handleSubmit()} disabled={saving}>
            {saving ? "Saving…" : editingIssued ? "Save changes" : editingInvoice ? "Update quotation" : isIssuing ? "Issue invoice" : "Save quotation"}
          </Button>
        </DialogFooter>
      </DialogContent>

      <StockShortfallDialog
        short={shortfall}
        allowed={invSettings.allow_negative_stock}
        onCancel={() => setShortfall(null)}
        onConfirm={() => { setShortfall(null); handleSubmit(true); }}
      />
    </Dialog>
  );
}
