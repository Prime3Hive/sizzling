// The message box used wherever a text is written: a new message, a template,
// a reminder. It counts pages as the networks do, and says so before a stray
// character triples the cost.

import * as React from 'react';
import { Textarea } from '@/components/ui/textarea';
import { cn, plural } from '@/lib/utils';
import { SMS_FIELDS, SMS_MAX_CHARS, WHATSAPP_MAX_CHARS, plainText, renderSample, smsLength, unknownFieldsIn } from '@/lib/sms';

export function MessageEditor({ id, value, onChange, rows = 5, placeholder, invoiceFields = true, autoFocus, whatsapp = false }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  /** Offer the fields only an invoice can fill (amount owed, due date…). */
  invoiceFields?: boolean;
  autoFocus?: boolean;
  /** A WhatsApp message: no pages to count, and any character is fine. */
  whatsapp?: boolean;
}) {
  const ref = React.useRef<HTMLTextAreaElement>(null);
  // Counted with sample values in place: "{name}" is six places, a name is more.
  const len = smsLength(renderSample(value));
  const unknown = unknownFieldsIn(value);
  const fields = SMS_FIELDS.filter((f) => invoiceFields || !f.invoice);

  const insert = (key: string) => {
    const el = ref.current;
    const token = `{${key}}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    // Put the cursor after what was inserted, once React has written it.
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); });
  };

  return (
    <div className="space-y-2">
      <Textarea
        ref={ref} id={id} rows={rows} value={value} autoFocus={autoFocus}
        maxLength={whatsapp ? WHATSAPP_MAX_CHARS : SMS_MAX_CHARS}
        placeholder={placeholder ?? 'Dear {name}, …'}
        onChange={(e) => onChange(e.target.value)}
        className="resize-y text-[15px] leading-relaxed"
        aria-describedby={`${id}-count`}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-xs text-muted-foreground">Add their</span>
        {fields.map((f) => (
          <button key={f.key} type="button" onClick={() => insert(f.key)}
            className="inline-flex h-7 items-center rounded-full border bg-card px-2.5 text-xs font-semibold text-foreground/80 transition-colors hover:border-foreground/40 hover:text-foreground">
            {f.label.toLowerCase()}
          </button>
        ))}
      </div>

      <p id={`${id}-count`} className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {whatsapp ? 'WhatsApp has no pages to pay for. Emoji and new lines are fine.' : len.chars === 0 ? 'One page is 160 characters.' : (
          <>
            <span className={cn('font-semibold', len.pages > 1 ? 'text-amber-700 dark:text-amber-400' : 'text-foreground')}>
              {plural(len.pages, 'page')}
            </span>
            {' '}a person · {len.chars} characters · {len.left} left on this page
          </>
        )}
      </p>

      {!whatsapp && len.unicode && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <span className="min-w-0 flex-1">
            <span className="font-mono font-bold">{len.costly.slice(0, 6).join('  ')}</span>
            {' '}{len.costly.length === 1 ? 'counts' : 'count'} as special with Termii, so a page holds 70 characters instead of 160.
          </span>
          {plainText(value) !== value && (
            <button type="button" onClick={() => onChange(plainText(value))} className="shrink-0 font-bold underline underline-offset-2">
              Use plain characters
            </button>
          )}
        </div>
      )}
      {unknown.length > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <span className="font-mono font-bold">{unknown.join(' ')}</span> will be sent exactly as written. Use the buttons above to add a field.
        </p>
      )}
    </div>
  );
}

/** How the text will look on the customer's phone. */
export function PhonePreview({ from, text, className }: { from: string; text: string; className?: string }) {
  return (
    <div className={cn('rounded-[1.75rem] border bg-muted/40 p-3', className)} aria-label="How it will look">
      <div className="flex flex-col items-center gap-0.5 border-b pb-2.5">
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-foreground" aria-hidden>
          {(from || '?').slice(0, 1).toUpperCase()}
        </span>
        <span className="text-xs font-semibold">{from || 'Sender name not set'}</span>
      </div>
      <div className="min-h-28 px-1 pt-3">
        {text.trim() ? (
          <p className="max-w-[92%] whitespace-pre-wrap break-words rounded-2xl rounded-bl-md bg-card px-3.5 py-2.5 text-[13.5px] leading-snug shadow-sm">
            {text}
          </p>
        ) : (
          <p className="px-1 text-xs text-muted-foreground">The message appears here as you write it.</p>
        )}
      </div>
    </div>
  );
}
