import * as React from "react";
import { CalendarIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatDate, parseYmd, ymd } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * The portal's one date field. It stands where `<Input type="date">` stood and
 * takes the same props: `value` and `min`/`max` are `YYYY-MM-DD` strings, and
 * `onChange` receives an event whose `target.value` is one. Without `value` it
 * keeps its own state, and `name` still puts the date in a submitted form.
 *
 * Why not the browser's own field: it writes the date the device's way, which
 * on many phones and laptops here is mm/dd/yyyy, so 3 April and 4 March look
 * alike. This one always reads "3 Apr 2027", as dates do everywhere else in
 * the portal.
 */
export interface DateInputProps {
  value?: string | null;
  defaultValue?: string;
  onChange?: (event: { target: { value: string; name?: string } }) => void;
  /** Called when the calendar closes, as a text field's blur would be. */
  onBlur?: () => void;
  min?: string;
  max?: string;
  name?: string;
  id?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-required"?: boolean | "true" | "false";
  autoFocus?: boolean;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const toDate = (s?: string | null) => (s && YMD.test(s) ? parseYmd(s) : undefined);

export const DateInput = React.forwardRef<HTMLButtonElement, DateInputProps>(function DateInput(
  { value, defaultValue, onChange, onBlur, min, max, name, id, required, disabled, className, placeholder = "Choose a date", autoFocus, ...aria },
  ref,
) {
  const controlled = value !== undefined;
  const [own, setOwn] = React.useState(defaultValue ?? "");
  const current = (controlled ? value : own) ?? "";
  const [open, setOpen] = React.useState(false);

  const selected = toDate(current);
  const from = toDate(min);
  const to = toDate(max);
  const thisYear = new Date().getFullYear();

  const set = (next: string) => {
    if (!controlled) setOwn(next);
    onChange?.({ target: { value: next, name } });
  };

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) onBlur?.(); }}>
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          autoFocus={autoFocus}
          {...aria}
          className={cn(
            "h-11 w-full justify-start gap-2 rounded-lg px-3 text-left text-base font-normal md:h-10 md:rounded-md md:text-sm",
            !selected && "text-muted-foreground",
            className,
          )}
        >
          <CalendarIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{selected ? formatDate(current) : placeholder}</span>
        </Button>
      </PopoverTrigger>
      {/* Carries the date into a submitted form, and lets the browser refuse
          the form when a required date is missing. Not reachable by Tab. */}
      {(name || required) && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute h-px w-px opacity-0"
          name={name}
          value={current}
          required={required}
          onChange={() => {}}
          onFocus={() => setOpen(true)}
        />
      )}
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected ?? to ?? undefined}
          onSelect={(day) => {
            // Choosing the selected day again leaves it selected.
            if (day) set(ymd(day));
            setOpen(false);
            onBlur?.();
          }}
          disabled={[...(from ? [{ before: from }] : []), ...(to ? [{ after: to }] : [])]}
          // Month and year lists, so a date of birth is two taps and not
          // three hundred presses of "previous month".
          captionLayout="dropdown-buttons"
          fromYear={from?.getFullYear() ?? 1940}
          toYear={to?.getFullYear() ?? thisYear + 10}
          classNames={{
            caption_label: "hidden",
            caption_dropdowns: "flex items-center justify-center gap-1.5",
            dropdown: "h-8 rounded-md border border-input bg-background px-1.5 text-sm",
            vhidden: "sr-only",
          }}
          initialFocus
          className="pointer-events-auto"
        />
        {!required && selected && (
          <div className="border-t p-2">
            <Button type="button" variant="ghost" size="sm" className="w-full" onClick={() => { set(""); setOpen(false); }}>
              Clear date
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
