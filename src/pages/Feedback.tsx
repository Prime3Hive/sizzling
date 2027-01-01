import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import {
  ASPECTS, BLANK_FEEDBACK, FEEDBACK_LIMITS, RATING_WORDS, RECOMMEND_OPTIONS,
  feedbackProblem, feedbackRow, type FeedbackDraft,
} from "@/lib/feedback";

// The public customer feedback page. No login: anyone with the link can send
// one. Layout follows the feedback template: one narrow card, four short
// questions, one button. The stars and the button carry the brand orange.

const STAR = "M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.05 1.1-6.5-4.7-4.6 6.5-.95z";

const legendClass = "p-0 font-display text-lg font-semibold leading-snug";
const fieldClass =
  "w-full rounded-xl border border-input bg-card px-3.5 py-3 text-base text-foreground placeholder:text-muted-foreground/80 " +
  "focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-ring";

// The rate limiter's message (PT429) is written for the visitor; anything else
// carries table and constraint names, so it goes to the console instead.
const errorText = (raw: unknown): string => {
  const err = raw as { code?: string; status?: number; message?: string } | null;
  if (err?.code === "PT429" || err?.status === 429) {
    return err.message || "Too many attempts. Please wait a few minutes and try again.";
  }
  console.error("[feedback]", err);
  return "We could not send your feedback. Please check your connection and try again.";
};

function Chip({ type, name, checked, onChange, children }: {
  type: "checkbox" | "radio"; name: string; checked: boolean; onChange: () => void; children: React.ReactNode;
}) {
  return (
    <label className="relative cursor-pointer">
      <input type={type} name={name} checked={checked} onChange={onChange} className="peer sr-only" />
      <span
        className={cn(
          "block rounded-full border border-border px-3.5 py-2 text-[15px] font-medium transition-colors",
          "hover:border-primary peer-checked:border-primary peer-checked:bg-brand-soft peer-checked:text-brand-soft-foreground",
          "peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
        )}
      >
        {children}
      </span>
    </label>
  );
}

export default function Feedback() {
  const [draft, setDraft] = useState<FeedbackDraft>(BLANK_FEEDBACK);
  const [hover, setHover] = useState(0);
  const [ratingError, setRatingError] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The rating that was sent, once it has been: the thank-you depends on it.
  const [sentRating, setSentRating] = useState<number | null>(null);

  const firstStar = useRef<HTMLInputElement>(null);
  const thanksTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const before = document.title;
    document.title = "Feedback · Sizzling Spices";
    return () => { document.title = before; };
  }, []);

  useEffect(() => {
    if (sentRating !== null) thanksTitle.current?.focus();
  }, [sentRating]);

  const set = <K extends keyof FeedbackDraft>(k: K, v: FeedbackDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const toggleAspect = (a: string) =>
    setDraft((d) => ({ ...d, aspects: d.aspects.includes(a) ? d.aspects.filter((x) => x !== a) : [...d.aspects, a] }));

  const shown = hover || draft.rating;
  const aspectsLegend =
    draft.rating === 0 ? "What stood out?" : draft.rating >= 4 ? "What did we get right?" : "What should we fix first?";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSendError(null);
    const problem = feedbackProblem(draft);
    if (problem) {
      if (!draft.rating) {
        setRatingError(true);
        firstStar.current?.focus();
      } else {
        setSendError(problem);
      }
      return;
    }
    setSending(true);
    try {
      const { error } = await supabase.from("customer_feedback").insert(feedbackRow(draft));
      if (error) throw error;
      setSentRating(draft.rating);
      setDraft(BLANK_FEEDBACK);
    } catch (err) {
      setSendError(errorText(err));
    } finally {
      setSending(false);
    }
  };

  const happy = (sentRating ?? 0) >= 4;

  return (
    <div className="min-h-screen bg-background px-4 pb-12 pt-8 text-foreground">
      <main className="mx-auto max-w-[520px] rounded-[18px] border bg-card px-6 py-7 shadow-card">
        <header className="flex flex-col gap-1.5 border-b pb-[22px]">
          <span className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.06em] text-primary">
            <img src="/icons/logo-64.png" srcSet="/icons/logo-64.png 1x, /icons/logo-128.png 2x" alt="" className="h-6 w-6 rounded object-contain" />
            Sizzling Spices
          </span>
          <h1 className="font-display text-3xl font-bold leading-[1.15] text-balance">How did we do?</h1>
          <p className="text-muted-foreground">Four quick taps. It takes about 30 seconds.</p>
        </header>

        {sentRating === null ? (
          <form onSubmit={submit} noValidate className="flex flex-col gap-[26px] pt-6">
            {/* Rating */}
            <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
              <legend className={legendClass}>Rate your experience</legend>
              <div className="mt-3 flex flex-wrap items-center gap-1" onMouseLeave={() => setHover(0)}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <label key={n} className="relative inline-flex cursor-pointer rounded-[10px] p-1" onMouseEnter={() => setHover(n)}>
                    <input
                      ref={n === 1 ? firstStar : undefined}
                      type="radio"
                      name="rating"
                      value={n}
                      checked={draft.rating === n}
                      onChange={() => { set("rating", n); setRatingError(false); }}
                      className="peer sr-only"
                    />
                    <svg
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      className={cn(
                        "h-[42px] w-[42px] rounded-lg transition-[transform,fill,stroke] duration-100 active:scale-90",
                        "peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-1 peer-focus-visible:outline-ring",
                        n <= shown ? "fill-brand stroke-brand" : "fill-transparent stroke-muted-foreground",
                      )}
                      strokeWidth={1.5}
                      strokeLinejoin="round"
                    >
                      <path d={STAR} />
                    </svg>
                    <span className="sr-only">{n} {n === 1 ? "star" : "stars"}, {RATING_WORDS[n].toLowerCase()}</span>
                  </label>
                ))}
                <span className="ml-2.5 min-h-6 font-semibold" aria-live="polite">{RATING_WORDS[shown] ?? ""}</span>
              </div>
              {ratingError && (
                <p role="alert" className="text-sm font-medium text-destructive">Pick a star rating so we know how it went.</p>
              )}
            </fieldset>

            {/* What stood out */}
            <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
              <legend className={legendClass}>{aspectsLegend}</legend>
              <p className="mt-3 text-sm text-muted-foreground">Tap all that apply.</p>
              <div className="flex flex-wrap gap-2">
                {ASPECTS.map((a) => (
                  <Chip key={a} type="checkbox" name="aspects" checked={draft.aspects.includes(a)} onChange={() => toggleAspect(a)}>
                    {a}
                  </Chip>
                ))}
              </div>
            </fieldset>

            {/* Recommend */}
            <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
              <legend className={legendClass}>Would you recommend us to a friend?</legend>
              <div className="mt-3 flex flex-wrap gap-2">
                {RECOMMEND_OPTIONS.map((o) => (
                  <Chip key={o.value} type="radio" name="recommend" checked={draft.recommend === o.value} onChange={() => set("recommend", o.value)}>
                    {o.label}
                  </Chip>
                ))}
              </div>
            </fieldset>

            {/* Comment */}
            <div className="flex flex-col gap-3">
              <label htmlFor="feedback-comment" className={cn(legendClass, "flex flex-wrap items-baseline gap-x-1.5")}>
                Anything you'd like us to know?
                <span className="font-sans text-[13px] font-medium tracking-normal text-muted-foreground">Optional</span>
              </label>
              <textarea
                id="feedback-comment"
                name="comment"
                maxLength={FEEDBACK_LIMITS.comment}
                value={draft.comment}
                onChange={(e) => set("comment", e.target.value)}
                placeholder="One thing we should keep doing, or one thing we should change."
                className={cn(fieldClass, "min-h-24 resize-y")}
              />
            </div>

            {/* Contact */}
            <div className="flex flex-col gap-3">
              <label htmlFor="feedback-contact" className={cn(legendClass, "flex flex-wrap items-baseline gap-x-1.5")}>
                Want a reply?
                <span className="font-sans text-[13px] font-medium tracking-normal text-muted-foreground">Optional</span>
              </label>
              <input
                id="feedback-contact"
                name="contact"
                type="text"
                autoComplete="off"
                maxLength={FEEDBACK_LIMITS.contact}
                value={draft.contact}
                onChange={(e) => set("contact", e.target.value)}
                placeholder="Email or phone number"
                className={fieldClass}
              />
            </div>

            {sendError && <p role="alert" className="text-sm font-medium text-destructive">{sendError}</p>}

            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-2 self-start rounded-xl bg-primary px-[26px] py-[13px] text-base font-semibold text-primary-foreground transition-[filter] hover:brightness-110 disabled:opacity-70"
            >
              {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {sending ? "Sending" : "Send feedback"}
            </button>
          </form>
        ) : (
          <section className="flex flex-col items-start gap-3 pt-6" aria-live="polite">
            <h2 ref={thanksTitle} tabIndex={-1} className="font-display text-2xl font-bold leading-tight outline-none">
              {happy ? "Thank you. Glad it went well." : "Thank you for being honest."}
            </h2>
            <p className="text-muted-foreground">
              {happy
                ? "We'll keep doing what worked for you."
                : "We're sorry we fell short. We'll use this to put it right."}
            </p>
            <button
              type="button"
              onClick={() => { setSentRating(null); setHover(0); }}
              className="rounded-xl border px-[18px] py-2.5 text-[15px] font-semibold text-primary transition-colors hover:border-primary"
            >
              Back to the form
            </button>
          </section>
        )}

        <p className="mt-[26px] border-t border-dashed pt-[18px] text-[13px] text-muted-foreground">
          Your answers go straight to the Sizzling Spices team. We only use your contact details to reply to you.
        </p>
      </main>
    </div>
  );
}
