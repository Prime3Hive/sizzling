import { describe, it, expect } from 'vitest';
import {
  suggestMatches, findSubset, applyRules, ruleMatches, firstRule, pairReversals,
  extractPayerName, narrationNames, dayDiff, isReversalNarration,
  type StatementLine, type LedgerCandidate, type OpenInvoice, type NarrationRule,
  type LedgerSuggestion, type InvoiceSuggestion,
} from './bankMatching';

const line = (id: string, date: string, amountMinor: number, narration = ''): StatementLine =>
  ({ id, date, amountMinor, narration });
const led = (id: string, date: string, amountMinor: number, kind: LedgerCandidate['kind'] = 'invoice_payment', party: string | null = null): LedgerCandidate =>
  ({ id, date, amountMinor, kind, label: id, party });
const inv = (id: string, customer: string, balanceMinor: number, issueDate = '2026-11-01'): OpenInvoice =>
  ({ id, number: id.toUpperCase(), customer, balanceMinor, issueDate });

const ledgerOnes = (s: ReturnType<typeof suggestMatches>) =>
  s.filter((x): x is LedgerSuggestion => x.type === 'ledger');
const invoiceOnes = (s: ReturnType<typeof suggestMatches>) =>
  s.filter((x): x is InvoiceSuggestion => x.type === 'invoice');

describe('dayDiff', () => {
  it('counts whole days across a month end', () => {
    expect(dayDiff('2026-11-30', '2026-12-02')).toBe(2);
    expect(dayDiff('2026-12-02', '2026-11-30')).toBe(-2);
  });
});

describe('one statement line to one ledger line', () => {
  it('matches the same amount within 3 days and marks it safe for bulk confirm', () => {
    const s = suggestMatches({
      lines: [line('s1', '2026-12-10', 2_500_000, 'TRF FRM ADA OBI')],
      ledger: [led('g1', '2026-12-08', 2_500_000, 'invoice_payment', 'Ada Obi')],
    });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: 'ledger', shape: 'one', lineIds: ['s1'], ledgerIds: ['g1'], exactUnique: true });
    expect(s[0].confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('does not match outside the window', () => {
    expect(suggestMatches({
      lines: [line('s1', '2026-12-10', 2_500_000)],
      ledger: [led('g1', '2026-12-06', 2_500_000)],
    })).toEqual([]);
  });

  it('does not match a kobo out', () => {
    expect(suggestMatches({
      lines: [line('s1', '2026-12-10', 2_500_000)],
      ledger: [led('g1', '2026-12-10', 2_500_001)],
    })).toEqual([]);
  });

  it('keeps money in and money out apart', () => {
    expect(suggestMatches({
      lines: [line('s1', '2026-12-10', -500_000)],
      ledger: [led('g1', '2026-12-10', 500_000)],
    })).toEqual([]);
  });

  it('matches expenses and payroll going out', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', -1_200_000), line('s2', '2026-12-28', -8_000_000)],
      ledger: [led('e1', '2026-12-09', -1_200_000, 'expense'), led('p1', '2026-12-28', -8_000_000, 'payroll')],
    }));
    expect(s.map((x) => [x.lineIds[0], x.ledgerIds[0]]).sort()).toEqual([['s1', 'e1'], ['s2', 'p1']]);
    expect(s.every((x) => x.exactUnique)).toBe(true);
  });

  it('is not "exact unique" when two lines could take the same ledger entry', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 500_000), line('s2', '2026-12-11', 500_000)],
      ledger: [led('g1', '2026-12-10', 500_000)],
    }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ lineIds: ['s1'], exactUnique: false });
    expect(s[0].confidence).toBeLessThan(0.9);
  });

  it('pairs equal amounts by nearest date and uses each side once', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 500_000), line('s2', '2026-12-12', 500_000)],
      ledger: [led('g1', '2026-12-12', 500_000), led('g2', '2026-12-10', 500_000)],
    }));
    expect(s.map((x) => [x.lineIds[0], x.ledgerIds[0]]).sort()).toEqual([['s1', 'g2'], ['s2', 'g1']]);
    expect(s.every((x) => !x.exactUnique)).toBe(true);
  });

  it('prefers the entry whose party the narration names', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 500_000, 'NIP/GTB/CHIDI EZE/DEC')],
      ledger: [led('g1', '2026-12-10', 500_000, 'invoice_payment', 'Ada Obi'), led('g2', '2026-12-11', 500_000, 'invoice_payment', 'Chidi Eze')],
    }));
    expect(s[0].ledgerIds).toEqual(['g2']);
  });
});

describe('many statement lines to one ledger line', () => {
  it("adds a day's small credits up to the day's takings", () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('a', '2026-12-10', 150_000), line('b', '2026-12-10', 250_000), line('c', '2026-12-10', 600_000)],
      ledger: [led('t1', '2026-12-10', 1_000_000, 'takings')],
    }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ shape: 'many-lines', ledgerIds: ['t1'], exactUnique: false });
    expect(s[0].lineIds.sort()).toEqual(['a', 'b', 'c']);
  });

  it('finds the lines that add up when the day has others too', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('a', '2026-12-10', 150_000), line('b', '2026-12-10', 250_000), line('x', '2026-12-10', 777_700)],
      ledger: [led('t1', '2026-12-10', 400_000, 'takings')],
    }));
    expect(s).toHaveLength(1);
    expect(s[0].lineIds.sort()).toEqual(['a', 'b']);
  });

  it('prefers a one-to-one match over a combination', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('a', '2026-12-10', 400_000), line('b', '2026-12-10', 150_000), line('c', '2026-12-10', 250_000)],
      ledger: [led('t1', '2026-12-10', 400_000, 'takings')],
    }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ shape: 'one', lineIds: ['a'] });
  });
});

describe('one statement line to many ledger lines', () => {
  it('matches a POS settlement to the sales it covers', () => {
    const s = ledgerOnes(suggestMatches({
      lines: [line('pos', '2026-12-11', 900_000, 'POS SETTLEMENT')],
      ledger: [led('s1', '2026-12-10', 300_000, 'takings'), led('s2', '2026-12-10', 600_000, 'takings'), led('s3', '2026-12-10', 123_400, 'takings')],
    }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ shape: 'many-ledger', lineIds: ['pos'] });
    expect(s[0].ledgerIds.sort()).toEqual(['s1', 's2']);
  });
});

describe('credits against open invoices', () => {
  it('uses a payer alias to find the organisation, then the exact balance', () => {
    const s = invoiceOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'NIP/UBA/NGOZI OKAFOR/LUNCH')],
      ledger: [],
      invoices: [inv('i1', 'Lagos Tech Hub', 4_000_000), inv('i2', 'Someone Else', 4_000_000)],
      aliases: [{ alias: 'Ngozi Okafor', customerName: 'Lagos Tech Hub' }],
    }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ lineId: 's1', customer: 'Lagos Tech Hub', confidence: 0.9 });
    expect(s[0].allocations).toEqual([{ invoiceId: 'i1', number: 'I1', amountMinor: 4_000_000 }]);
  });

  it('splits a bulk payment across several invoices of one customer', () => {
    const s = invoiceOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 9_500_000, 'TRF FRM LAGOS TECH HUB LTD')],
      ledger: [],
      invoices: [
        inv('i1', 'Lagos Tech Hub Ltd', 4_000_000), inv('i2', 'Lagos Tech Hub Ltd', 5_500_000),
        inv('i3', 'Lagos Tech Hub Ltd', 1_234_500), inv('i4', 'Other Co', 9_500_000 - 1),
      ],
    }));
    expect(s).toHaveLength(1);
    expect(s[0].allocations.map((a) => a.invoiceId).sort()).toEqual(['i1', 'i2']);
    expect(s[0].allocations.reduce((t, a) => t + a.amountMinor, 0)).toBe(9_500_000);
  });

  it('suggests a part payment when the customer has one open invoice', () => {
    const s = invoiceOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 1_000_000, 'FROM ADA OBI')],
      ledger: [],
      invoices: [inv('i1', 'Ada Obi', 2_500_000)],
    }));
    expect(s[0].allocations).toEqual([{ invoiceId: 'i1', number: 'I1', amountMinor: 1_000_000 }]);
    expect(s[0].confidence).toBeLessThan(0.6);
  });

  it('with nobody named, only a single invoice with exactly that balance', () => {
    const one = invoiceOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'NIP TRANSFER')], ledger: [],
      invoices: [inv('i1', 'Lagos Tech Hub', 4_000_000)],
    }));
    expect(one).toHaveLength(1);
    expect(one[0].confidence).toBeLessThan(0.7);

    const two = suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'NIP TRANSFER')], ledger: [],
      invoices: [inv('i1', 'Lagos Tech Hub', 4_000_000), inv('i2', 'Other Co', 4_000_000)],
    });
    expect(two).toEqual([]);
  });

  it('does not use an invoice issued well after the money arrived', () => {
    expect(suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'NIP TRANSFER')], ledger: [],
      invoices: [inv('i1', 'Lagos Tech Hub', 4_000_000, '2026-12-20')],
    })).toEqual([]);
  });

  it('uses an invoice once', () => {
    const s = invoiceOnes(suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'FROM ADA OBI'), line('s2', '2026-12-11', 4_000_000, 'FROM ADA OBI')],
      ledger: [], invoices: [inv('i1', 'Ada Obi', 4_000_000)],
    }));
    expect(s).toHaveLength(1);
  });

  it('prefers a recorded payment in the ledger over a new receipt', () => {
    const s = suggestMatches({
      lines: [line('s1', '2026-12-10', 4_000_000, 'FROM ADA OBI')],
      ledger: [led('g1', '2026-12-10', 4_000_000, 'invoice_payment', 'Ada Obi')],
      invoices: [inv('i1', 'Ada Obi', 4_000_000)],
    });
    expect(s).toHaveLength(1);
    expect(s[0].type).toBe('ledger');
  });

  it('ignores debits', () => {
    expect(suggestMatches({
      lines: [line('s1', '2026-12-10', -4_000_000, 'TO ADA OBI')], ledger: [],
      invoices: [inv('i1', 'Ada Obi', 4_000_000)],
    })).toEqual([]);
  });
});

describe('findSubset', () => {
  it('finds an exact combination', () => {
    const hit = findSubset(1000, [700, 250, 300, 50]);
    expect(hit).not.toBeNull();
    expect(hit!.indexes.reduce((t, i) => t + [700, 250, 300, 50][i], 0)).toBe(1000);
  });

  it('says when a second combination exists', () => {
    expect(findSubset(500, [200, 300, 500], { minCount: 1 })!.unique).toBe(false);
    expect(findSubset(500, [200, 300, 123])!.unique).toBe(true);
  });

  it('returns null when nothing adds up', () => {
    expect(findSubset(1000, [700, 250])).toBeNull();
    expect(findSubset(0, [1, 2])).toBeNull();
  });

  it('respects the minimum count', () => {
    expect(findSubset(500, [500, 100], { minCount: 2 })).toBeNull();
  });

  it('stays bounded on a large day', () => {
    const amounts = Array.from({ length: 400 }, (_, i) => 1_000_003 + i * 7);
    const t0 = Date.now();
    findSubset(123_456_789, amounts);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('narration rules', () => {
  const rule = (over: Partial<NarrationRule>): NarrationRule =>
    ({ id: 'r', pattern: 'NIP CHARGE', matchType: 'contains', direction: 'debit', action: 'charge', ...over });

  it('contains, ignoring case and spacing', () => {
    expect(ruleMatches(rule({}), { narration: 'nip  charge for trf 123', amountMinor: -5375 })).toBe(true);
    expect(ruleMatches(rule({}), { narration: 'NIP TRANSFER', amountMinor: -5375 })).toBe(false);
  });

  it('starts with', () => {
    const r = rule({ pattern: 'Stamp Duty', matchType: 'starts_with' });
    expect(ruleMatches(r, { narration: 'STAMP DUTY CHARGE', amountMinor: -5000 })).toBe(true);
    expect(ruleMatches(r, { narration: 'FGN STAMP DUTY', amountMinor: -5000 })).toBe(false);
  });

  it('regex, and a broken one never fires', () => {
    const vat = rule({ pattern: '\\bVAT\\b', matchType: 'regex' });
    expect(ruleMatches(vat, { narration: 'VAT ON NIP CHARGE', amountMinor: -403 })).toBe(true);
    expect(ruleMatches(vat, { narration: 'PRIVATE TRANSFER', amountMinor: -403 })).toBe(false);
    expect(ruleMatches(rule({ pattern: '([', matchType: 'regex' }), { narration: '([', amountMinor: -1 })).toBe(false);
  });

  it('respects direction, the amount limit and the active flag', () => {
    expect(ruleMatches(rule({}), { narration: 'NIP CHARGE', amountMinor: 5375 })).toBe(false);
    expect(ruleMatches(rule({ direction: 'any' }), { narration: 'NIP CHARGE', amountMinor: 5375 })).toBe(true);
    expect(ruleMatches(rule({ direction: 'credit' }), { narration: 'NIP CHARGE', amountMinor: -5375 })).toBe(false);
    expect(ruleMatches(rule({ maxAmountMinor: 100_000 }), { narration: 'NIP CHARGE', amountMinor: -200_000 })).toBe(false);
    expect(ruleMatches(rule({ maxAmountMinor: 100_000 }), { narration: 'NIP CHARGE', amountMinor: -100_000 })).toBe(true);
    expect(ruleMatches(rule({ isActive: false }), { narration: 'NIP CHARGE', amountMinor: -5375 })).toBe(false);
    expect(ruleMatches(rule({ pattern: '  ' }), { narration: 'NIP CHARGE', amountMinor: -5375 })).toBe(false);
  });

  it('takes the first rule by priority', () => {
    const rules = [
      rule({ id: 'late', pattern: 'CHARGE', priority: 50 }),
      rule({ id: 'early', pattern: 'NIP CHARGE', priority: 10, action: 'post_account', accountCode: '5450' }),
    ];
    expect(firstRule(rules, { narration: 'NIP CHARGE', amountMinor: -1 })!.id).toBe('early');
  });

  it('applies rules to many lines, one hit each', () => {
    const rules: NarrationRule[] = [
      rule({ id: 'nip' }),
      rule({ id: 'dir', pattern: 'JOHN DIRECTOR', action: 'transfer', accountCode: '2400' }),
      rule({ id: 'payee', pattern: 'IKEDC', action: 'payee', payee: 'Ikeja Electric', direction: 'any' }),
    ];
    const hits = applyRules([
      line('a', '2026-12-01', -5375, 'NIP CHARGE'),
      line('b', '2026-12-01', -50_000_000, 'TRF TO JOHN DIRECTOR'),
      line('c', '2026-12-01', -9_000_000, 'IKEDC PREPAID'),
      line('d', '2026-12-01', 2_000_000, 'TRF FRM ADA'),
    ], rules);
    expect(hits).toEqual([
      { lineId: 'a', ruleId: 'nip', action: 'charge', accountCode: null, payee: null, amountMinor: -5375 },
      { lineId: 'b', ruleId: 'dir', action: 'transfer', accountCode: '2400', payee: null, amountMinor: -50_000_000 },
      { lineId: 'c', ruleId: 'payee', action: 'payee', accountCode: null, payee: 'Ikeja Electric', amountMinor: -9_000_000 },
    ]);
  });
});

describe('reversals', () => {
  it('spots the words', () => {
    expect(isReversalNarration('RVSL NIP TRF 123')).toBe(true);
    expect(isReversalNarration('Reversal of failed transfer')).toBe(true);
    expect(isReversalNarration('TRAVERSAL LTD')).toBe(false);
  });

  it('pairs a debit with the equal credit that reverses it', () => {
    expect(pairReversals([
      line('d', '2026-12-10', -2_000_000, 'NIP TRF TO ADA'),
      line('c', '2026-12-11', 2_000_000, 'RVSL NIP TRF TO ADA'),
      line('x', '2026-12-11', 2_000_000, 'TRF FRM CHIDI'),
    ])).toEqual([{ a: 'd', b: 'c', amountMinor: 2_000_000 }]);
  });

  it('needs the word, equal amounts and a short gap', () => {
    expect(pairReversals([line('d', '2026-12-10', -2_000_000, 'A'), line('c', '2026-12-11', 2_000_000, 'B')])).toEqual([]);
    expect(pairReversals([line('d', '2026-12-10', -2_000_000, 'A'), line('c', '2026-12-11', 1_999_999, 'RVSL')])).toEqual([]);
    expect(pairReversals([line('d', '2026-12-01', -2_000_000, 'A'), line('c', '2026-12-11', 2_000_000, 'RVSL')])).toEqual([]);
  });

  it('uses each line once and prefers a shared reference', () => {
    const lines: StatementLine[] = [
      { id: 'd1', date: '2026-12-10', amountMinor: -5000, narration: 'CHARGE', reference: 'R1' },
      { id: 'd2', date: '2026-12-10', amountMinor: -5000, narration: 'CHARGE', reference: 'R2' },
      { id: 'c2', date: '2026-12-11', amountMinor: 5000, narration: 'REVERSAL', reference: 'R2' },
    ];
    expect(pairReversals(lines)).toEqual([{ a: 'd2', b: 'c2', amountMinor: 5000 }]);
  });
});

describe('payer names', () => {
  it('reads common transfer narrations', () => {
    expect(extractPayerName('TRF FRM ADA OBI TO SIZZLING SPICES')).toBe('ADA OBI');
    expect(extractPayerName('NIP FROM NGOZI OKAFOR/INV 42')).toBe('NGOZI OKAFOR');
    expect(extractPayerName('NIP/GTB/CHIDI EZE/LUNCH ORDER 000123')).toBe('CHIDI EZE');
    expect(extractPayerName('STAMP DUTY')).toBeNull();
  });

  it('matches whole names only', () => {
    expect(narrationNames('TRF FRM ADA OBI', 'Ada Obi')).toBe(true);
    expect(narrationNames('TRF FRM CANADA OBI', 'Ada Obi')).toBe(false);
    expect(narrationNames('TRF FRM ADA', 'Ada')).toBe(false);
  });
});
