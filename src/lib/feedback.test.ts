import { describe, expect, it } from 'vitest';
import { BLANK_FEEDBACK, contactHref, feedbackProblem, feedbackRow, summariseFeedback } from './feedback';

describe('feedbackProblem', () => {
  it('asks for a rating and nothing else', () => {
    expect(feedbackProblem(BLANK_FEEDBACK)).toMatch(/star rating/);
    expect(feedbackProblem({ ...BLANK_FEEDBACK, rating: 4 })).toBeNull();
  });

  it('refuses a rating outside one to five', () => {
    expect(feedbackProblem({ ...BLANK_FEEDBACK, rating: 6 })).not.toBeNull();
    expect(feedbackProblem({ ...BLANK_FEEDBACK, rating: 2.5 })).not.toBeNull();
  });

  it('refuses a comment past the limit', () => {
    expect(feedbackProblem({ ...BLANK_FEEDBACK, rating: 5, comment: 'x'.repeat(501) })).toMatch(/500/);
    expect(feedbackProblem({ ...BLANK_FEEDBACK, rating: 5, comment: 'x'.repeat(500) })).toBeNull();
  });
});

describe('feedbackRow', () => {
  it('trims text and stores blanks as null', () => {
    expect(feedbackRow({ rating: 3, aspects: ['Taste'], recommend: 'yes', comment: '  Nice  ', contact: '   ' })).toEqual({
      rating: 3, aspects: ['Taste'], recommend: 'yes', comment: 'Nice', contact: null, source: 'link',
    });
  });
});

describe('contactHref', () => {
  it('links an email or a phone number and leaves anything else alone', () => {
    expect(contactHref('ada@example.com')).toBe('mailto:ada@example.com');
    expect(contactHref('0803 123 4567')).toBe('tel:08031234567');
    expect(contactHref('call me')).toBeNull();
    expect(contactHref(null)).toBeNull();
  });
});

describe('summariseFeedback', () => {
  it('is empty with no responses', () => {
    expect(summariseFeedback([])).toEqual({
      count: 0, average: null, spread: [0, 0, 0, 0, 0], recommendPct: null, topAspects: [],
    });
  });

  it('averages ratings, counts the spread and ranks what stood out', () => {
    const s = summariseFeedback([
      { rating: 5, recommend: 'yes', aspects: ['Taste', 'Packaging'] },
      { rating: 4, recommend: 'yes', aspects: ['Taste'] },
      { rating: 2, recommend: 'no', aspects: ['Delivery time'] },
      { rating: 5, recommend: null, aspects: [] },
    ]);
    expect(s.count).toBe(4);
    expect(s.average).toBe(4);
    expect(s.spread).toEqual([0, 1, 0, 1, 2]);
    // Two of the three who answered said yes.
    expect(s.recommendPct).toBe(67);
    expect(s.topAspects[0]).toEqual({ label: 'Taste', count: 2 });
  });
});
