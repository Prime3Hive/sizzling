// The seller's details as printed on invoices and sent in the structured export.
//
// They live in the company_profile table (one row, edited under Admin > Bank
// accounts). Until that table exists, or while it is empty, the details typed
// for purchase orders on this device are used, then the built-in defaults.

export interface SellerDetails {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  /** Tax Identification Number; '' when not set. */
  tin: string;
  /** CAC registration number; '' when not set. */
  rcNumber: string;
}

export const DEFAULT_SELLER: SellerDetails = {
  name: 'Sizzling Spices',
  tagline: 'Delectable finger foods, spices and more.',
  address: 'No 4 Ogbu E.O Street, Off Abdurrahman Mora Street, Kado Estate, Nigeria',
  phone: '07011000453, 08127575751',
  email: '',
  tin: '',
  rcNumber: '',
};

const LPO_KEY = 'lpo_company_details';

/** The purchase-order company details saved on this device, if any. */
export function localSeller(): SellerDetails {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LPO_KEY);
    if (!raw) return { ...DEFAULT_SELLER };
    const c = JSON.parse(raw) as Record<string, string>;
    const taxId = String(c.taxId ?? '').trim();
    // The LPO form has one "Tax ID / RC number" box and ships with a placeholder.
    const isPlaceholder = /^RC-?0+$/i.test(taxId);
    const isRc = /^RC/i.test(taxId);
    return {
      name: c.name?.trim() || DEFAULT_SELLER.name,
      tagline: c.tagline?.trim() || DEFAULT_SELLER.tagline,
      address: [c.address, c.city].map((s) => (s ?? '').trim()).filter(Boolean).join(', ') || DEFAULT_SELLER.address,
      phone: c.phone?.trim() || DEFAULT_SELLER.phone,
      email: c.email?.trim() || DEFAULT_SELLER.email,
      tin: isPlaceholder || isRc ? '' : taxId,
      rcNumber: isRc && !isPlaceholder ? taxId : '',
    };
  } catch {
    return { ...DEFAULT_SELLER };
  }
}

/** Fill a seller from a company_profile row (or the same shape sent to the public page). */
export function sellerFromRow(row: Record<string, any> | null | undefined, fallback: SellerDetails = DEFAULT_SELLER): SellerDetails {
  if (!row) return { ...fallback };
  const pick = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);
  return {
    name: pick(row.name, fallback.name),
    tagline: pick(row.tagline, fallback.tagline),
    address: pick(row.address, fallback.address),
    phone: pick(row.phone, fallback.phone),
    email: pick(row.email, fallback.email),
    tin: pick(row.tin, fallback.tin),
    rcNumber: pick(row.rc_number ?? row.rcNumber, fallback.rcNumber),
  };
}

/** The seller's details: the company profile, else what this device has. */
export async function loadSeller(): Promise<SellerDetails> {
  const local = localSeller();
  try {
    // Loaded here so the pure helpers above can be used without a database client.
    const { supabase } = await import('@/integrations/supabase/client');
    const { data, error } = await (supabase as any)
      .from('company_profile')
      .select('name, tagline, address, phone, email, tin, rc_number')
      .limit(1)
      .maybeSingle();
    if (error || !data) return local;
    return sellerFromRow(data, local);
  } catch {
    return local;
  }
}
