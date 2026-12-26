import { describe, expect, it } from 'vitest';
import { formatNairaCard, formatNairaCompact, parseNairaFigure } from './currency';

describe('formatNairaCard', () => {
  it('shows the full figure under a million', () => {
    expect(formatNairaCard(0)).toBe(formatNairaCompact(0));
    expect(formatNairaCard(42_500)).toBe(formatNairaCompact(42_500));
    expect(formatNairaCard(999_999.99)).toBe(formatNairaCompact(999_999.99));
  });

  it('shortens millions to one decimal', () => {
    expect(formatNairaCard(17_372_676.8)).toBe('₦17.4m');
    expect(formatNairaCard(1_000_000)).toBe('₦1m');
    expect(formatNairaCard(1_250_000)).toBe('₦1.3m');
    expect(formatNairaCard(250_400_000)).toBe('₦250.4m');
  });

  it('moves to billions instead of printing 1000m', () => {
    expect(formatNairaCard(999_960_000)).toBe('₦1bn');
    expect(formatNairaCard(2_400_000_000)).toBe('₦2.4bn');
  });

  it('keeps the sign', () => {
    expect(formatNairaCard(-3_200_000)).toBe('-₦3.2m');
  });

  it('never contains a space, so it cannot wrap', () => {
    for (const n of [1_000_000, 17_372_676.8, -3_200_000, 2_400_000_000]) {
      expect(formatNairaCard(n)).not.toMatch(/\s/);
    }
  });
});

describe('parseNairaFigure', () => {
  it('reads back what formatNairaCompact writes', () => {
    for (const n of [0, 850, 42_500.5, 17_372_676.8, -1_234.56]) {
      expect(parseNairaFigure(formatNairaCompact(n))).toBeCloseTo(n, 2);
    }
  });

  it('reads the hand-written minus used on the reports', () => {
    expect(parseNairaFigure('−₦1,234.00')).toBe(-1234);
    expect(parseNairaFigure('-₦500')).toBe(-500);
  });

  it('leaves anything else alone', () => {
    expect(parseNairaFigure('₦17.4m')).toBeNull();
    expect(parseNairaFigure('12 items')).toBeNull();
    expect(parseNairaFigure('₦1,5')).toBeNull();
    expect(parseNairaFigure('—')).toBeNull();
    expect(parseNairaFigure('')).toBeNull();
  });
});
