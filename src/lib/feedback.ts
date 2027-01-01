// Customer feedback: what the public /feedback page asks, and how the answers
// are summed up for the admin. The database enforces the limits
// (20270101100000_customer_feedback.sql); the copies here only let an honest
// visitor see a plain sentence instead of a refused request.

export type Recommend = 'yes' | 'not_sure' | 'no';
export type FeedbackStatus = 'new' | 'read' | 'archived';

export interface CustomerFeedback {
  id: string;
  rating: number;
  aspects: string[];
  recommend: Recommend | null;
  comment: string | null;
  contact: string | null;
  source: string;
  status: FeedbackStatus;
  created_at: string;
  updated_at: string;
}

export const RATING_WORDS: Record<number, string> = {
  1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Very good', 5: 'Excellent',
};

/** The quick choices under "What stood out?". Stored as written here. */
export const ASPECTS = [
  'Taste',
  'Freshness',
  'Packaging',
  'Delivery time',
  'Our staff',
  'Value for money',
  'Ease of ordering',
  'Something else',
] as const;

export const RECOMMEND_OPTIONS: { value: Recommend; label: string }[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'not_sure', label: 'Not sure' },
  { value: 'no', label: 'No' },
];

export const recommendLabel = (r: Recommend | null): string =>
  RECOMMEND_OPTIONS.find((o) => o.value === r)?.label ?? 'No answer';

export const FEEDBACK_LIMITS = { comment: 500, contact: 120 } as const;

export interface FeedbackDraft {
  rating: number;
  aspects: string[];
  recommend: Recommend | null;
  comment: string;
  contact: string;
}

export const BLANK_FEEDBACK: FeedbackDraft = {
  rating: 0, aspects: [], recommend: null, comment: '', contact: '',
};

/** The one thing a response must have is a rating. Null when it can be sent. */
export function feedbackProblem(d: FeedbackDraft): string | null {
  if (!Number.isInteger(d.rating) || d.rating < 1 || d.rating > 5) {
    return 'Pick a star rating so we know how it went.';
  }
  if (d.comment.trim().length > FEEDBACK_LIMITS.comment) {
    return `Please keep your comment under ${FEEDBACK_LIMITS.comment} characters.`;
  }
  if (d.contact.trim().length > FEEDBACK_LIMITS.contact) {
    return 'That email or phone number is too long.';
  }
  return null;
}

/** The row to insert: trimmed, with blanks as null. */
export function feedbackRow(d: FeedbackDraft) {
  return {
    rating: d.rating,
    aspects: d.aspects,
    recommend: d.recommend,
    comment: d.comment.trim() || null,
    contact: d.contact.trim() || null,
    source: 'link',
  };
}

/** mailto: or tel: for what the customer left, or null when it is neither. */
export function contactHref(contact: string | null): string | null {
  const c = (contact ?? '').trim();
  if (!c) return null;
  if (/^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(c)) return `mailto:${c}`;
  if (/^[0-9+()./ -]{5,}$/.test(c)) return `tel:${c.replace(/[^0-9+]/g, '')}`;
  return null;
}

export interface FeedbackSummary {
  count: number;
  /** Mean rating to one decimal place, or null with no responses. */
  average: number | null;
  /** How many gave each rating; index 0 is one star. */
  spread: [number, number, number, number, number];
  /** Share answering Yes, out of those who answered the question. */
  recommendPct: number | null;
  /** The choices tapped most, commonest first. */
  topAspects: { label: string; count: number }[];
}

export function summariseFeedback(rows: Pick<CustomerFeedback, 'rating' | 'recommend' | 'aspects'>[]): FeedbackSummary {
  const spread: FeedbackSummary['spread'] = [0, 0, 0, 0, 0];
  const aspects = new Map<string, number>();
  let total = 0, answered = 0, yes = 0;
  for (const r of rows) {
    if (r.rating >= 1 && r.rating <= 5) spread[r.rating - 1] += 1;
    total += r.rating;
    if (r.recommend) { answered += 1; if (r.recommend === 'yes') yes += 1; }
    for (const a of r.aspects ?? []) aspects.set(a, (aspects.get(a) ?? 0) + 1);
  }
  return {
    count: rows.length,
    average: rows.length ? Math.round((total / rows.length) * 10) / 10 : null,
    spread,
    recommendPct: answered ? Math.round((yes / answered) * 100) : null,
    topAspects: [...aspects.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}
