// Nigerian Naira currency formatting utilities

export const formatNaira = (amount: number): string => {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
  }).format(amount);
};

export const formatNairaCompact = (amount: number): string => {
  const formatted = formatNaira(amount);
  return formatted.replace('NGN', '₦');
};

/**
 * Abbreviated Naira for dense dashboards / chart axes / KPI sub-labels.
 * e.g. 2_400_000_000 → "₦2.4bn", 1_250_000 → "₦1.3m", 42_000 → "₦42k", 850 → "₦850", -5000 → "-₦5k".
 */
export const formatNairaShort = (amount: number): string => {
  const n = Number(amount) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 && abs >= 0.5 ? '-' : '';
  // Each step starts where the one below would round up to 1000, so there is
  // never a "₦1000k" or "₦1000m".
  if (abs >= 999_500_000) return `${sign}₦${(abs / 1_000_000_000).toFixed(abs >= 9_950_000_000 ? 0 : 1)}bn`;
  if (abs >= 999_500)     return `${sign}₦${(abs / 1_000_000).toFixed(abs >= 9_950_000 ? 0 : 1)}m`;
  if (abs >= 999.5)       return `${sign}₦${(abs / 1_000).toFixed(0)}k`;
  return `${sign}₦${abs.toFixed(0)}`;
};

/**
 * Naira for a summary card, where a full figure would wrap on a phone.
 * Under a million the full figure fits and is shown as is; from a million up
 * it is shortened to one decimal: 17_372_676.8 -> "₦17.4m", 2_400_000_000 ->
 * "₦2.4bn". Pair it with the full figure on tap (see Money in shell/ui).
 */
export const formatNairaCard = (amount: number): string => {
  const n = Number(amount) || 0;
  const abs = Math.abs(n);
  if (abs < 1_000_000) return formatNairaCompact(n);
  const sign = n < 0 ? '-' : '';
  const trim = (v: number) => v.toFixed(1).replace(/\.0$/, '');
  // 999_950_000 and up would round to "1000m", so it reads as billions.
  if (abs >= 999_950_000) return `${sign}₦${trim(abs / 1_000_000_000)}bn`;
  return `${sign}₦${trim(abs / 1_000_000)}m`;
};

/**
 * Reads a figure written by formatNaira/formatNairaCompact back into a number.
 * Returns null for anything that is not a plain full Naira amount, so text
 * such as "₦17.4m" or "12 items" is left alone.
 */
export const parseNairaFigure = (text: string): number | null => {
  const m = /^([-−])?\s*(?:₦|NGN)\s?([-−])?(\d{1,3}(?:,\d{3})*|\d+)(\.\d+)?$/.exec(text.trim());
  if (!m) return null;
  const value = Number(m[3].replace(/,/g, '') + (m[4] ?? ''));
  return m[1] || m[2] ? -value : value;
};
