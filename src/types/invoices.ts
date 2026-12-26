export type InvoiceType = 'daily_sales' | 'event';
export type InvoiceStatus = 'quotation' | 'invoice' | 'cancelled';
export type PaymentStatus = 'unpaid' | 'partial' | 'paid';
/** What a line is: goods or a service, or a delivery or packaging charge. */
export type InvoiceLineType = 'item' | 'delivery' | 'packaging';
export type LineDiscountType = 'percent' | 'amount';
/** What the form saves: a quotation, or an invoice issued straight away. */
export type InvoiceDocumentKind = 'quotation' | 'invoice';

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string | null;
  sku_id: string | null;
  description: string;
  /** Multi-line list of sub-items included in this cost (event invoices) */
  item_details: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  /** Net of the line's own discount. */
  total_price: number;
  sort_order: number;
  created_at: string;
  // Added by 20261226300000_invoicing_inventory_p1; absent on older databases.
  line_type?: InvoiceLineType | null;
  discount_type?: LineDiscountType | null;
  discount_value?: number | null;
  discount_amount?: number | null;
}

export interface Invoice {
  id: string;
  user_id: string;
  quotation_number: string;
  invoice_number: string | null;
  invoice_type: InvoiceType;
  status: InvoiceStatus;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  /** Customer Tax Identification Number — required for B2B invoices filed with the NRS */
  customer_tin: string | null;
  event_name: string | null;
  event_date: string | null;
  event_venue: string | null;
  number_of_guests: number | null;
  subtotal: number;
  discount_percent: number;
  discount_amount: number;
  tax_percent: number;
  tax_amount: number;
  service_charge_percent: number;
  service_charge_amount: number;
  /** Waiter cost is factored into total_amount */
  waiter_required: boolean;
  number_of_waiters: number | null;
  cost_per_waiter: number | null;
  waiter_total: number;
  total_amount: number;
  amount_paid: number;
  /** Credit notes raised against the invoice (20261226100000); absent before it. */
  amount_credited?: number | null;
  payment_status: PaymentStatus;
  issue_date: string;
  /** Quotations only: the last day the quoted prices hold. */
  valid_until: string | null;
  /** When payment is due. Absent until 20261226300000 is applied. */
  due_date?: string | null;
  /** Days from the invoice date to the due date; 0 = due on receipt. */
  payment_terms_days?: number | null;
  converted_at: string | null;
  notes: string | null;
  terms: string | null;
  /** Bank account details for client payment */
  account_name: string | null;
  account_number: string | null;
  bank_name: string | null;
  recorded_in_finance: boolean;
  finance_recorded_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
  archived: boolean;
  items?: InvoiceItem[];
}

export interface InvoiceFormItem {
  description: string;
  /** Bullet-point list of sub-items included at this price (event only) */
  item_details: string;
  quantity: number;
  unit: string;
  unit_price: number;
  total_price: number;
  product_id: string;
  sku_id: string;
  line_type: InvoiceLineType;
  discount_type: LineDiscountType;
  /** A percentage or a naira amount, per discount_type; 0 = none. */
  discount_value: number;
}

export interface InvoiceFormData {
  invoice_type: InvoiceType;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  customer_address: string;
  customer_tin: string;
  event_name: string;
  event_date: string;
  event_venue: string;
  number_of_guests: string;
  issue_date: string;
  valid_until: string;
  /** Days from the issue date to the due date. */
  payment_terms_days: string;
  due_date: string;
  discount_percent: string;
  tax_percent: string;
  service_charge_percent: string;
  waiter_required: boolean;
  number_of_waiters: string;
  cost_per_waiter: string;
  notes: string;
  terms: string;
  account_name: string;
  account_number: string;
  bank_name: string;
}

export const makeBlankItem = (lineType: InvoiceLineType = 'item'): InvoiceFormItem => ({
  description: lineType === 'delivery' ? 'Delivery' : lineType === 'packaging' ? 'Packaging' : '',
  item_details: '',
  quantity: 1,
  unit: 'lot',
  unit_price: 0,
  total_price: 0,
  product_id: '',
  sku_id: '',
  line_type: lineType,
  discount_type: 'percent',
  discount_value: 0,
});

/** Payment terms offered on the form, in days from the issue date. */
export const PAYMENT_TERMS: { days: number; label: string }[] = [
  { days: 0, label: 'Due on receipt' },
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
  { days: 60, label: '60 days' },
];

export const DEFAULT_TERMS =
  'Payment is due by the due date shown on the invoice. Quoted prices are valid until the date shown on the quotation.';

export const UNITS = ['lot', 'pcs', 'kg', 'g', 'L', 'mL', 'plate', 'portion', 'head', 'hr', 'day'];

export const STATUS_LABELS: Record<InvoiceStatus, string> = {
  quotation: 'Quotation',
  invoice: 'Invoice',
  cancelled: 'Cancelled',
};

export const TYPE_LABELS: Record<InvoiceType, string> = {
  daily_sales: 'Daily Sales',
  event: 'Event',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: 'Unpaid',
  partial: 'Partial',
  paid: 'Paid',
};
