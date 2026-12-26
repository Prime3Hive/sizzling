import { describe, expect, it } from 'vitest';
import {
  allocateMinor, computeInvoiceTotals, invoiceSummaryRows, lineDiscountLabel, lineTotals, storedInvoiceTotals, toNaira,
} from './invoiceTotals';

/** The arithmetic the form used before line discounts existed, as it stored it. */
function legacy(itemsSubtotal: number, discountPct: number, servicePct: number, taxPct: number, waiter = 0) {
  const discountAmt = (itemsSubtotal * discountPct) / 100;
  const afterDiscount = itemsSubtotal - discountAmt;
  const serviceAmt = (afterDiscount * servicePct) / 100;
  const vatBase = afterDiscount + serviceAmt;
  const taxAmt = (vatBase * taxPct) / 100;
  return Math.round((vatBase + taxAmt + waiter) * 100) / 100;
}

describe('lineTotals', () => {
  it('multiplies quantity by price to the kobo', () => {
    expect(lineTotals({ quantity: 3, unit_price: 1250.5 })).toMatchObject({ grossMinor: 375150, discountMinor: 0, netMinor: 375150 });
    expect(lineTotals({ quantity: 2.5, unit_price: 999.99 }).grossMinor).toBe(249998); // 2499.975 rounds up
  });

  it('takes a percentage discount off the line', () => {
    expect(lineTotals({ quantity: 10, unit_price: 1000, discount_type: 'percent', discount_value: 12.5 }))
      .toMatchObject({ grossMinor: 1000000, discountMinor: 125000, netMinor: 875000 });
  });

  it('takes an amount discount off the line, never more than the line', () => {
    expect(lineTotals({ quantity: 1, unit_price: 5000, discount_type: 'amount', discount_value: 750 }).netMinor).toBe(425000);
    expect(lineTotals({ quantity: 1, unit_price: 500, discount_type: 'amount', discount_value: 900 }))
      .toMatchObject({ discountMinor: 50000, netMinor: 0 });
  });

  it('ignores a discount of nothing, and a percentage above 100', () => {
    expect(lineTotals({ quantity: 1, unit_price: 500, discount_type: 'percent', discount_value: 0 }).discountMinor).toBe(0);
    expect(lineTotals({ quantity: 1, unit_price: 500, discount_type: 'percent', discount_value: 250 }).netMinor).toBe(0);
  });
});

describe('computeInvoiceTotals', () => {
  it('adds VAT at 7.5% to a plain sale', () => {
    const t = computeInvoiceTotals({ lines: [{ quantity: 2, unit_price: 5000 }], taxPercent: 7.5 });
    expect(t.itemsNetMinor).toBe(1000000);
    expect(t.taxMinor).toBe(75000);
    expect(t.totalMinor).toBe(1075000);
    expect(t.subtotalMinor).toBe(1000000);
  });

  it('totals a document-level discount exactly as the old form did', () => {
    const cases: [number, number, number, number, number][] = [
      [10000, 10, 0, 7.5, 0],
      [1001, 10, 0, 7.5, 0],
      [1001, 0, 0, 7.5, 0],
      [45250.5, 5, 0, 7.5, 0],
      [333333.33, 12.5, 10, 7.5, 25000],
      [900.9, 7, 5, 7.5, 0],
      [87650, 15, 10, 7.5, 40000],
      [1234.56, 2.5, 0, 0, 0],
      [250000, 0, 10, 7.5, 15000],
    ];
    for (const [sub, d, s, tax, waiter] of cases) {
      const t = computeInvoiceTotals({
        lines: [{ quantity: 1, unit_price: sub }], discountPercent: d, serviceChargePercent: s, taxPercent: tax, waiterTotal: waiter,
      });
      expect(toNaira(t.totalMinor), `subtotal ${sub}, discount ${d}%`).toBeCloseTo(legacy(sub, d, s, tax, waiter), 2);
    }
  });

  it('always shows parts that add up to the total', () => {
    for (const sub of [1001, 900.9, 333333.33, 77.77, 12345.67]) {
      for (const d of [0, 7, 12.5]) {
        for (const s of [0, 5, 10]) {
          const t = computeInvoiceTotals({
            lines: [{ quantity: 1, unit_price: sub }, { quantity: 1, unit_price: 1500, line_type: 'delivery' }],
            discountPercent: d, serviceChargePercent: s, taxPercent: 7.5, waiterTotal: 5000,
          });
          expect(t.itemsNetMinor - t.docDiscountMinor + t.serviceChargeMinor + t.chargesMinor + t.taxMinor + t.waiterMinor).toBe(t.totalMinor);
          expect(t.taxMinor).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('keeps delivery and packaging out of the discount and the service charge, but charges VAT on them', () => {
    const t = computeInvoiceTotals({
      lines: [
        { quantity: 1, unit_price: 100000 },
        { quantity: 1, unit_price: 5000, line_type: 'delivery' },
        { quantity: 2, unit_price: 500, line_type: 'packaging' },
      ],
      discountPercent: 10, serviceChargePercent: 5, taxPercent: 7.5,
    });
    expect(t.docDiscountMinor).toBe(1000000);       // 10% of 100,000 only
    expect(t.serviceChargeMinor).toBe(450000);      // 5% of 90,000
    expect(t.deliveryMinor).toBe(500000);
    expect(t.packagingMinor).toBe(100000);
    expect(t.taxableMinor).toBe(9000000 + 450000 + 600000);
    expect(t.taxMinor).toBe(753750);                // 7.5% of 100,500
    expect(t.totalMinor).toBe(10803750);
    expect(t.subtotalMinor).toBe(10600000);
  });

  it('applies line discounts before the document discount', () => {
    const t = computeInvoiceTotals({
      lines: [
        { quantity: 4, unit_price: 2500, discount_type: 'percent', discount_value: 10 },
        { quantity: 1, unit_price: 6000, discount_type: 'amount', discount_value: 1000 },
      ],
      discountPercent: 5, taxPercent: 7.5,
    });
    expect(t.itemsGrossMinor).toBe(1600000);
    expect(t.lineDiscountMinor).toBe(200000);
    expect(t.itemsNetMinor).toBe(1400000);
    expect(t.docDiscountMinor).toBe(70000);
    expect(t.taxMinor).toBe(99750);
    expect(t.totalMinor).toBe(1429750);
  });

  it('passes waiters on with no discount, service charge or VAT', () => {
    const t = computeInvoiceTotals({
      lines: [{ quantity: 1, unit_price: 200000 }], discountPercent: 10, serviceChargePercent: 10, taxPercent: 7.5, waiterTotal: 30000,
    });
    expect(t.totalMinor).toBe(18000000 + 1800000 + 1485000 + 3000000);
    expect(t.subtotalMinor).toBe(23000000);
  });

  it('charges no VAT at 0%', () => {
    const t = computeInvoiceTotals({ lines: [{ quantity: 3, unit_price: 333.33 }], discountPercent: 3, taxPercent: 0 });
    expect(t.taxMinor).toBe(0);
    expect(t.totalMinor).toBe(t.itemsNetMinor - t.docDiscountMinor);
  });

  it('copes with an empty document', () => {
    expect(computeInvoiceTotals({ lines: [] }).totalMinor).toBe(0);
  });
});

describe('storedInvoiceTotals', () => {
  const old = {
    subtotal: 60000, discount_percent: 10, discount_amount: 5000, tax_percent: 7.5, tax_amount: 3375,
    service_charge_percent: 0, service_charge_amount: 0, waiter_total: 10000, total_amount: 58375, amount_paid: 20000,
  };
  const oldItems = [{ quantity: 2, unit_price: 25000, total_price: 50000 }];

  it('shows a document saved before line discounts with the figures it was saved with', () => {
    const t = storedInvoiceTotals(old, oldItems);
    expect(t.totalMinor).toBe(5837500);
    expect(t.docDiscountMinor).toBe(500000);
    expect(t.taxMinor).toBe(337500);
    expect(t.itemsNetMinor).toBe(5000000);
    expect(t.lineDiscountMinor).toBe(0);
    expect(t.balanceMinor).toBe(3837500);
    expect(t.itemsNetMinor - t.docDiscountMinor + t.serviceChargeMinor + t.chargesMinor + t.taxMinor + t.waiterMinor).toBe(t.totalMinor);
  });

  it('never recalculates a stored total, even one a kobo off', () => {
    expect(storedInvoiceTotals({ ...old, total_amount: 58375.01 }, oldItems).totalMinor).toBe(5837501);
  });

  it('agrees with computeInvoiceTotals for a document saved by the new form', () => {
    const lines = [
      { quantity: 4, unit_price: 2500, discount_type: 'percent', discount_value: 10 },
      { quantity: 1, unit_price: 1500, line_type: 'delivery' },
    ];
    const c = computeInvoiceTotals({ lines, discountPercent: 5, taxPercent: 7.5 });
    const s = storedInvoiceTotals(
      {
        subtotal: toNaira(c.subtotalMinor), discount_amount: toNaira(c.docDiscountMinor), tax_amount: toNaira(c.taxMinor),
        service_charge_amount: toNaira(c.serviceChargeMinor), waiter_total: 0, total_amount: toNaira(c.totalMinor),
      },
      lines.map((l, i) => ({ ...l, total_price: toNaira(c.lines[i].netMinor), discount_amount: toNaira(c.lines[i].discountMinor) })),
    );
    expect(s).toMatchObject(c);
  });

  it('lists the rows of the totals block, which add up to the total', () => {
    const t = storedInvoiceTotals(old, oldItems);
    const rows = invoiceSummaryRows(old, t);
    expect(rows.map((r) => r.label)).toEqual(['Items subtotal', 'Discount (10%)', 'VAT (7.5%)', 'Waiter service', 'Total', 'Amount paid', 'Balance due']);
    const total = rows.find((r) => r.kind === 'total')!;
    const above = rows.slice(0, rows.indexOf(total)).reduce((s, r) => s + r.minor, 0);
    expect(above).toBe(total.minor);
    expect(rows[rows.length - 1].minor).toBe(3837500);
  });
});

describe('helpers', () => {
  it('labels a line discount', () => {
    expect(lineDiscountLabel({ discount_type: 'percent', discount_value: 10 })).toBe('10%');
    expect(lineDiscountLabel({ discount_type: 'percent', discount_value: 12.5 })).toBe('12.5%');
    expect(lineDiscountLabel({ discount_type: 'amount', discount_value: 1500 })).toBe('1,500.00');
    expect(lineDiscountLabel({ discount_type: 'percent', discount_value: 0 })).toBe('');
  });

  it('shares an amount so the shares add up', () => {
    expect(allocateMinor(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateMinor(753750, [9000000, 450000, 500000, 100000]).reduce((s, n) => s + n, 0)).toBe(753750);
    expect(allocateMinor(500, [0, 0])).toEqual([0, 0]);
    expect(allocateMinor(0, [5, 5])).toEqual([0, 0]);
  });
});
