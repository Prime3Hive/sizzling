import { plural } from "@/lib/utils";
import { formatNairaCompact } from "@/lib/currency";
import { type Invoice } from "@/types/invoices";
import { formatDate } from "@/lib/dates";
import { type SellerDetails } from "@/lib/company";
import { useSeller } from "@/hooks/useSeller";
import { invoiceSummaryRows, lineDiscountLabel, storedInvoiceTotals, toNaira } from "@/lib/invoiceTotals";

interface Props {
  invoice: Invoice;
  /** Seller details; looked up from the company profile when left out. */
  seller?: SellerDetails;
}

const termsLabel = (days: number | null | undefined) => {
  const d = Math.max(0, Math.round(Number(days) || 0));
  return d === 0 ? "Due on receipt" : plural(d, "day");
};

export default function InvoicePrintView({ invoice, seller }: Props) {
  const COMPANY = useSeller(seller);
  const isEvent = invoice.invoice_type === "event";
  const docType = invoice.status === "quotation" ? "QUOTATION" : "INVOICE";
  const displayNumber = invoice.invoice_number ?? invoice.quotation_number;
  const items = invoice.items ?? [];
  const accentColor = isEvent ? "#7c3aed" : "#1d4ed8";

  const s: Record<string, React.CSSProperties> = {
    page:         { fontFamily: "Arial, sans-serif", color: "#111", fontSize: 13, lineHeight: 1.5, padding: 32 },
    header:       { display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 28 },
    companyName:  { fontSize: 22, fontWeight: 700, color: "#b91c1c", marginBottom: 4 },
    companyInfo:  { fontSize: 12, color: "#555" },
    docType:      { fontSize: 26, fontWeight: 700, textAlign: "right" as const, letterSpacing: 2, color: accentColor },
    docNum:       { fontSize: 12, textAlign: "right" as const, color: "#555", marginTop: 4 },
    divider:      { borderTop: "2px solid #e5e7eb", margin: "16px 0" },
    thinDivider:  { borderTop: "1px solid #e5e7eb", margin: "12px 0" },
    sectionTitle: { fontSize: 11, fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: 1, color: "#888", marginBottom: 6 },
    metaGrid:     { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px 32px", marginBottom: 20 },
    label:        { fontSize: 11, color: "#888", marginBottom: 2 },
    value:        { fontSize: 13, fontWeight: 600 },
    valueLight:   { fontSize: 13, color: "#333" },
    table:        { width: "100%", borderCollapse: "collapse" as const, marginBottom: 20 },
    th:           { background: "#f3f4f6", padding: "8px 10px", textAlign: "left" as const, fontSize: 11, fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: 0.5, color: "#555" },
    thRight:      { background: "#f3f4f6", padding: "8px 10px", textAlign: "right" as const, fontSize: 11, fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: 0.5, color: "#555" },
    td:           { padding: "8px 10px", borderBottom: "1px solid #e5e7eb", fontSize: 13, verticalAlign: "top" },
    tdRight:      { padding: "8px 10px", borderBottom: "1px solid #e5e7eb", fontSize: 13, textAlign: "right" as const, verticalAlign: "top" },
    totalsBox:    { marginLeft: "auto", width: 280, marginTop: 8 },
    totalsRow:    { display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 13 },
    totalsTotal:  { display: "flex", justifyContent: "space-between", padding: "8px 0", fontSize: 15, fontWeight: 700, borderTop: "2px solid #111", marginTop: 4 },
    foot:         { fontSize: 11, color: "#888", marginTop: 32, borderTop: "1px solid #e5e7eb", paddingTop: 12 },
    acctBox:      { border: `1px solid ${accentColor}30`, borderRadius: 6, padding: "12px 16px", background: `${accentColor}08`, marginTop: 16 },
    acctGrid:     { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, fontSize: 13 },
    waiterRow:    { background: "#f9fafb", borderTop: "1px dashed #d1d5db", borderBottom: "1px dashed #d1d5db" },
  };

  // The same figures the PDF prints (src/lib/invoiceTotals.ts). What was saved
  // is what is shown: nothing here recalculates a stored total.
  const totals = storedInvoiceTotals(invoice, items);
  const summary = invoiceSummaryRows(invoice, totals);
  const hasLineDiscount = totals.lines.some((l) => l.discountMinor > 0);

  const isCancelled = invoice.status === "cancelled";

  return (
    <div style={{ ...s.page, position: "relative" }}>

      {/* ── Cancelled watermark ── */}
      {isCancelled && (
        <div style={{
          position: "absolute", top: "50%", left: "50%",
          transform: "translate(-50%, -50%) rotate(-35deg)",
          fontSize: 72, fontWeight: 900, color: "#ef444420",
          letterSpacing: 6, whiteSpace: "nowrap", pointerEvents: "none",
          userSelect: "none", zIndex: 0,
        }}>
          CANCELLED
        </div>
      )}

      {/* ── Header ── */}
      <div style={{ ...s.header, position: "relative", zIndex: 1 }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
          {/* Company logo */}
          <img
            src="/favicon.png"
            alt="Sizzling Spices logo"
            style={{ width: 52, height: 52, objectFit: "contain", borderRadius: 8, flexShrink: 0 }}
            onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
          />
          <div>
            <div style={s.companyName}>{COMPANY.name}</div>
            <div style={{ ...s.companyInfo, fontStyle: "italic", marginBottom: 4 }}>{COMPANY.tagline}</div>
            <div style={s.companyInfo}>{COMPANY.address}</div>
            <div style={s.companyInfo}>{[COMPANY.phone, COMPANY.email].filter(Boolean).join(" | ")}</div>
            {(COMPANY.tin || COMPANY.rcNumber) && (
              <div style={{ ...s.companyInfo, color: "#111", fontWeight: 600, marginTop: 2 }}>
                {[COMPANY.tin && `TIN: ${COMPANY.tin}`, COMPANY.rcNumber && `RC: ${COMPANY.rcNumber}`].filter(Boolean).join("   ")}
              </div>
            )}
          </div>
        </div>
        <div>
          <div style={s.docType}>{docType}</div>
          <div style={s.docNum}># {displayNumber}</div>
          {invoice.invoice_number && invoice.status !== "quotation" && (
            <div style={{ ...s.docNum, color: "#aaa", marginTop: 2 }}>
              Quotation ref: {invoice.quotation_number}
            </div>
          )}
          {isCancelled && (
            <div style={{ ...s.docNum, color: "#ef4444", fontWeight: 700, marginTop: 6 }}>
              ✕ CANCELLED
            </div>
          )}
        </div>
      </div>

      <div style={s.divider} />

      {/* ── Bill to + Dates ── */}
      <div style={s.metaGrid}>
        {/* Bill To */}
        <div>
          <div style={s.sectionTitle}>Bill To</div>
          <div style={s.value}>{invoice.customer_name}</div>
          {invoice.customer_email   && <div style={s.valueLight}>{invoice.customer_email}</div>}
          {invoice.customer_phone   && <div style={s.valueLight}>{invoice.customer_phone}</div>}
          {invoice.customer_address && <div style={s.valueLight}>{invoice.customer_address}</div>}
          {invoice.customer_tin     && <div style={s.valueLight}>TIN: {invoice.customer_tin}</div>}
        </div>

        {/* Dates */}
        <div>
          <div style={s.sectionTitle}>Details</div>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "3px 12px" }}>
            <span style={s.label}>Issue date</span>
            <span style={s.valueLight}>{formatDate(invoice.issue_date)}</span>
            {/* A validity date belongs to a quotation; an invoice has a due date. */}
            {invoice.status === "quotation" && invoice.valid_until && (
              <>
                <span style={s.label}>Valid until</span>
                <span style={s.valueLight}>{formatDate(invoice.valid_until)}</span>
              </>
            )}
            {invoice.converted_at && (
              <>
                <span style={s.label}>Invoice date</span>
                <span style={s.valueLight}>{formatDate(invoice.converted_at)}</span>
              </>
            )}
            {invoice.status !== "quotation" && invoice.due_date && (
              <>
                <span style={s.label}>Due date</span>
                <span style={{ ...s.valueLight, fontWeight: 700 }}>{formatDate(invoice.due_date)}</span>
              </>
            )}
            {invoice.payment_terms_days != null && (
              <>
                <span style={s.label}>Payment terms</span>
                <span style={s.valueLight}>{termsLabel(invoice.payment_terms_days)}</span>
              </>
            )}
            <span style={s.label}>Status</span>
            <span style={{ ...s.valueLight, fontWeight: 600, color: accentColor }}>
              {invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1)}
            </span>
          </div>
        </div>
      </div>

      {/* ── Event details (event only) ── */}
      {isEvent && (invoice.event_name || invoice.event_date || invoice.event_venue || invoice.number_of_guests) && (
        <>
          <div style={s.thinDivider} />
          <div style={{ marginBottom: 16 }}>
            <div style={s.sectionTitle}>Event Details</div>
            <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "3px 12px", fontSize: 13 }}>
              {invoice.event_name && (
                <>
                  <span style={s.label}>Event</span>
                  <span style={s.valueLight}>{invoice.event_name}</span>
                </>
              )}
              {invoice.event_date && (
                <>
                  <span style={s.label}>Date</span>
                  <span style={s.valueLight}>{formatDate(invoice.event_date)}</span>
                </>
              )}
              {invoice.event_venue && (
                <>
                  <span style={s.label}>Venue</span>
                  <span style={s.valueLight}>{invoice.event_venue}</span>
                </>
              )}
              {invoice.number_of_guests != null && (
                <>
                  <span style={s.label}>Guests</span>
                  <span style={s.valueLight}>{invoice.number_of_guests.toLocaleString()}</span>
                </>
              )}
            </div>
          </div>
        </>
      )}

      <div style={s.divider} />

      {/* ── Line items ── */}
      <div style={s.sectionTitle}>
        {isEvent ? "Services & Packages" : "Products & Items"}
      </div>
      <table style={s.table}>
        <thead>
          <tr>
            <th style={s.th}>#</th>
            <th style={s.th}>{isEvent ? "Package / Service" : "Description"}</th>
            <th style={s.thRight}>Qty</th>
            <th style={s.th}>Unit</th>
            <th style={s.thRight}>Unit Price</th>
            {hasLineDiscount && <th style={s.thRight}>Discount</th>}
            <th style={s.thRight}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => {
            const subLines = item.item_details
              ? item.item_details.split("\n").filter(Boolean)
              : [];
            const line = totals.lines[idx];
            return (
              <tr key={item.id ?? idx}>
                <td style={{ ...s.td, color: "#999", width: 24 }}>{idx + 1}</td>
                <td style={s.td}>
                  <div style={{ fontWeight: 600 }}>{item.description}</div>
                  {line.lineType !== "item" && (
                    <div style={{ fontSize: 11, color: "#666", fontStyle: "italic" }}>
                      {line.lineType === "delivery" ? "Delivery charge" : "Packaging charge"}
                    </div>
                  )}
                  {subLines.length > 0 && (
                    <ul style={{ marginTop: 4, paddingLeft: 0, listStyle: "none" }}>
                      {subLines.map((line, li) => (
                        <li key={li} style={{ fontSize: 11, color: "#666", display: "flex", gap: 6, marginTop: 2 }}>
                          <span style={{ color: accentColor, flexShrink: 0 }}>·</span>
                          <span>{line.replace(/^[-•·]\s*/, "")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td style={s.tdRight}>{item.quantity}</td>
                <td style={s.td}>{item.unit}</td>
                <td style={s.tdRight}>{formatNairaCompact(item.unit_price)}</td>
                {hasLineDiscount && (
                  <td style={{ ...s.tdRight, color: "#dc2626" }}>
                    {line.discountMinor > 0 && (
                      <>
                        − {formatNairaCompact(toNaira(line.discountMinor))}
                        {item.discount_type !== "amount" && lineDiscountLabel(item) && (
                          <div style={{ fontSize: 11 }}>{lineDiscountLabel(item)}</div>
                        )}
                      </>
                    )}
                  </td>
                )}
                <td style={{ ...s.tdRight, fontWeight: 600 }}>{formatNairaCompact(toNaira(line.netMinor))}</td>
              </tr>
            );
          })}

          {/* Waiter row (event only) */}
          {isEvent && invoice.waiter_required && invoice.waiter_total > 0 && (
            <tr style={s.waiterRow}>
              <td style={{ ...s.td, color: "#999" }}>—</td>
              <td style={s.td}>
                <div style={{ fontWeight: 600 }}>Waiter Service</div>
                {invoice.number_of_waiters != null && invoice.cost_per_waiter != null && (
                  <div style={{ fontSize: 11, color: "#666", marginTop: 2 }}>
                    {invoice.number_of_waiters} waiter{invoice.number_of_waiters > 1 ? "s" : ""} ×{" "}
                    {formatNairaCompact(invoice.cost_per_waiter)} each
                  </div>
                )}
              </td>
              <td style={s.tdRight}>{invoice.number_of_waiters ?? ""}</td>
              <td style={s.td}>waiter</td>
              <td style={s.tdRight}>
                {invoice.cost_per_waiter != null ? formatNairaCompact(invoice.cost_per_waiter) : ""}
              </td>
              {hasLineDiscount && <td style={s.tdRight} />}
              <td style={{ ...s.tdRight, fontWeight: 600 }}>{formatNairaCompact(invoice.waiter_total)}</td>
            </tr>
          )}
        </tbody>
      </table>

      {/* ── Totals ── */}
      <div style={s.totalsBox}>
        {summary.map((row) => row.kind === "total" ? (
          <div key={row.label} style={s.totalsTotal}>
            <span>Total</span>
            <span style={{ color: accentColor }}>{formatNairaCompact(toNaira(row.minor))}</span>
          </div>
        ) : (
          <div key={row.label}>
            <div style={{
              ...s.totalsRow,
              ...(row.kind === "discount" ? { color: "#dc2626" } : {}),
              ...(row.kind === "paid" ? { color: "#16a34a" } : {}),
              ...(row.kind === "balance" ? { fontWeight: 700 } : {}),
            }}>
              <span style={row.kind === "normal" ? { color: "#555" } : undefined}>{row.label}</span>
              <span>{row.minor < 0 ? "− " : ""}{formatNairaCompact(toNaira(Math.abs(row.minor)))}</span>
            </div>
            {row.note && <div style={{ fontSize: 11, color: "#888", marginTop: -2 }}>{row.note}</div>}
          </div>
        ))}
      </div>

      {/* ── Account details ── */}
      {(invoice.bank_name || invoice.account_number || invoice.account_name) && (
        <>
          <div style={s.thinDivider} />
          <div style={s.sectionTitle}>Payment Account Details</div>
          <div style={s.acctBox}>
            <div style={s.acctGrid}>
              {invoice.bank_name && (
                <div>
                  <div style={s.label}>Bank</div>
                  <div style={s.value}>{invoice.bank_name}</div>
                </div>
              )}
              {invoice.account_number && (
                <div>
                  <div style={s.label}>Account Number</div>
                  <div style={{ ...s.value, fontFamily: "monospace", letterSpacing: 1 }}>
                    {invoice.account_number}
                  </div>
                </div>
              )}
              {invoice.account_name && (
                <div>
                  <div style={s.label}>Account Name</div>
                  <div style={s.value}>{invoice.account_name}</div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ── Notes & Terms ── */}
      {(invoice.notes || invoice.terms) && (
        <>
          <div style={s.thinDivider} />
          {invoice.notes && (
            <div style={{ marginBottom: 10 }}>
              <div style={s.sectionTitle}>Notes</div>
              <div style={{ fontSize: 12, color: "#555", whiteSpace: "pre-wrap" }}>{invoice.notes}</div>
            </div>
          )}
          {invoice.terms && (
            <div>
              <div style={s.sectionTitle}>Terms &amp; Conditions</div>
              <div style={{ fontSize: 12, color: "#555", whiteSpace: "pre-wrap" }}>{invoice.terms}</div>
            </div>
          )}
        </>
      )}

      {/* ── Footer ── */}
      <div style={s.foot}>
        <div style={{ textAlign: "center" }}>
          Thank you for your business! · {COMPANY.name} · {COMPANY.phone}
        </div>
      </div>
    </div>
  );
}
