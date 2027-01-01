import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Check, Copy, CornerUpLeft, ExternalLink, Loader2, Mail, Phone, Star, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Paged } from "@/components/ui/paged";
import { ListToolbar } from "@/components/shell/phone";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { safeFormat } from "@/lib/safeDate";
import { cn } from "@/lib/utils";
import {
  RATING_WORDS, contactHref, recommendLabel, summariseFeedback,
  type CustomerFeedback, type FeedbackStatus,
} from "@/lib/feedback";

// What customers sent from the public /feedback page: the link to give out,
// the figures, and each response. Shown as a tab of Admin › Messages.

const FEEDBACK_KEY = ["customer-feedback"];

type StatusFilter = "all" | FeedbackStatus;
type RatingFilter = "all" | "low" | "high";

function Stars({ rating, className }: { rating: number; className?: string }) {
  return (
    <span className={cn("inline-flex gap-0.5", className)} role="img" aria-label={`${rating} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} aria-hidden className={cn("h-4 w-4", n <= rating ? "fill-brand text-brand" : "text-muted-foreground/40")} />
      ))}
    </span>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export default function FeedbackInbox() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>("all");
  const [selected, setSelected] = useState<CustomerFeedback | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomerFeedback | null>(null);
  const [copied, setCopied] = useState(false);

  const link = `${window.location.origin}/feedback`;

  const { data: rows = [], isLoading, error } = useQuery<CustomerFeedback[]>({
    queryKey: FEEDBACK_KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_feedback")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as CustomerFeedback[];
    },
    retry: false,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: FEEDBACK_KEY });
    qc.invalidateQueries({ queryKey: ["customer-feedback-new"] });
  };

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: FeedbackStatus }) => {
      const { error } = await supabase.from("customer_feedback").update({ status }).eq("id", id);
      if (error) throw error;
      return status;
    },
    onSuccess: (status) => {
      refresh();
      setSelected((s) => (s ? { ...s, status } : s));
    },
    onError: (e: Error) => toast({ title: "Could not update the feedback", description: e.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("customer_feedback").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      toast({ title: "Feedback deleted" });
      setDeleteTarget(null);
      setSelected(null);
    },
    onError: (e: Error) => toast({ title: "Could not delete the feedback", description: e.message, variant: "destructive" }),
  });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Could not copy", description: link });
    }
  };

  const open = (f: CustomerFeedback) => {
    setSelected(f);
    if (f.status === "new") setStatus.mutate({ id: f.id, status: "read" });
  };

  // Archived responses still count: archiving tidies the list, it does not
  // take a rating back.
  const summary = summariseFeedback(rows);

  const q = search.trim().toLowerCase();
  const filtered = rows.filter((f) => {
    if (statusFilter !== "all" && f.status !== statusFilter) return false;
    if (ratingFilter === "low" && f.rating > 3) return false;
    if (ratingFilter === "high" && f.rating < 4) return false;
    if (!q) return true;
    return (f.comment ?? "").toLowerCase().includes(q)
      || (f.contact ?? "").toLowerCase().includes(q)
      || f.aspects.some((a) => a.toLowerCase().includes(q));
  });

  const tableMissing = (error as { code?: string } | null)?.code === "PGRST205";
  const selectedHref = contactHref(selected?.contact ?? null);

  return (
    <div className="space-y-4">
      {/* The link to give out */}
      <Card>
        <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Feedback link</p>
            <p className="text-xs text-muted-foreground">
              Anyone with this link can send feedback without signing in. Share it by WhatsApp or SMS, or print it as a QR code.
            </p>
            <p className="mt-1.5 truncate rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs">{link}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" className="gap-1.5" onClick={copyLink}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy link"}
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" asChild>
              <a href="/feedback" target="_blank" rel="noreferrer">
                <ExternalLink className="h-3.5 w-3.5" /> Open
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : error ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {tableMissing
              ? "Feedback is not set up in the database yet. Apply the customer feedback migration, then reload this page."
              : "Could not load the feedback. Reload the page to try again."}
          </CardContent>
        </Card>
      ) : (
        <>
          {summary.count > 0 && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Figure label="Average rating" value={`${summary.average?.toFixed(1)} / 5`} />
              <Figure label="Responses" value={String(summary.count)} />
              <Figure label="Would recommend" value={summary.recommendPct === null ? "No answers" : `${summary.recommendPct}%`}
                sub={summary.recommendPct === null ? undefined : "of those who answered"} />
              <Figure label="Mentioned most" value={summary.topAspects[0]?.label ?? "Nothing yet"}
                sub={summary.topAspects[0] ? `${summary.topAspects[0].count} ${summary.topAspects[0].count === 1 ? "time" : "times"}` : undefined} />
            </div>
          )}

          <ListToolbar
            className="gap-3"
            search={search}
            onSearch={setSearch}
            searchPlaceholder="Search feedback…"
            activeCount={(statusFilter !== "all" ? 1 : 0) + (ratingFilter !== "all" ? 1 : 0)}
            filters={[
              {
                label: "Status",
                node: (
                  <div className="flex flex-wrap gap-1">
                    {(["all", "new", "read", "archived"] as const).map((s) => (
                      <Button key={s} size="sm" variant={statusFilter === s ? "default" : "outline"} className="h-9 capitalize"
                        onClick={() => setStatusFilter(s)}>
                        {s}
                      </Button>
                    ))}
                  </div>
                ),
              },
              {
                label: "Rating",
                node: (
                  <div className="flex flex-wrap gap-1">
                    {([["all", "Any rating"], ["low", "3 stars or less"], ["high", "4 and 5 stars"]] as const).map(([v, label]) => (
                      <Button key={v} size="sm" variant={ratingFilter === v ? "default" : "outline"} className="h-9"
                        onClick={() => setRatingFilter(v)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                ),
              },
            ]}
          />

          {filtered.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
                <Star className="h-10 w-10 text-muted-foreground/40" />
                <p className="text-muted-foreground">
                  {rows.length === 0 ? "No feedback yet. Share the link above to start collecting it." : "No feedback matches these filters."}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Paged items={filtered} resetKey={`${statusFilter}|${ratingFilter}|${search}`}>{(page) => (
              <div className="space-y-2">
                {page.map((f) => (
                  <Card
                    key={f.id}
                    role="button"
                    tabIndex={0}
                    className={cn("cursor-pointer transition-shadow hover:shadow-sm", f.status === "new" && "border-primary/30 bg-brand-soft/50")}
                    onClick={() => open(f)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(f); } }}
                  >
                    <CardContent className="flex items-start gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Stars rating={f.rating} />
                          <span className={cn("text-sm", f.status === "new" ? "font-semibold" : "font-medium")}>{RATING_WORDS[f.rating]}</span>
                          {f.status !== "read" && (
                            <Badge variant="outline" className={cn("text-[10px]", f.status === "new" && "border-primary/40 text-primary")}>{f.status}</Badge>
                          )}
                          {f.contact && <Badge variant="secondary" className="text-[10px]">Wants a reply</Badge>}
                        </div>
                        <p className={cn("mt-1 truncate text-sm", !f.comment && "text-muted-foreground")}>{f.comment || "No comment"}</p>
                        {f.aspects.length > 0 && <p className="truncate text-xs text-muted-foreground">{f.aspects.join(" · ")}</p>}
                      </div>
                      <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">{safeFormat(f.created_at, "d MMM, HH:mm")}</span>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}</Paged>
          )}
        </>
      )}

      {/* One response */}
      <AlertDialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <AlertDialogContent className="max-w-lg">
          {selected && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="flex flex-wrap items-center gap-2">
                  <Stars rating={selected.rating} />
                  <span>{RATING_WORDS[selected.rating]}</span>
                </AlertDialogTitle>
                <AlertDialogDescription asChild>
                  <div className="space-y-3 pt-2 text-foreground">
                    <p className="text-xs text-muted-foreground">Received {safeFormat(selected.created_at, "d MMM yyyy 'at' HH:mm")}</p>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                      <dt className="text-muted-foreground">Stood out</dt>
                      <dd>{selected.aspects.length ? selected.aspects.join(", ") : "Nothing picked"}</dd>
                      <dt className="text-muted-foreground">Would recommend</dt>
                      <dd>{recommendLabel(selected.recommend)}</dd>
                      <dt className="text-muted-foreground">Contact</dt>
                      <dd className="break-all">
                        {!selected.contact ? "None left" : selectedHref ? (
                          <a href={selectedHref} className="inline-flex items-center gap-1 text-primary hover:underline">
                            {selectedHref.startsWith("mailto:") ? <Mail className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
                            {selected.contact}
                          </a>
                        ) : selected.contact}
                      </dd>
                    </dl>
                    <div className={cn("whitespace-pre-wrap rounded-lg border bg-muted/30 p-3 text-sm", !selected.comment && "text-muted-foreground")}>
                      {selected.comment || "No comment"}
                    </div>
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter className="flex-wrap gap-2 sm:justify-between">
                <div className="flex flex-wrap gap-2">
                  {selected.status !== "archived" ? (
                    <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setStatus.mutate({ id: selected.id, status: "archived" })}>
                      <Archive className="h-3.5 w-3.5" /> Archive
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setStatus.mutate({ id: selected.id, status: "read" })}>
                      <CornerUpLeft className="h-3.5 w-3.5" /> Unarchive
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" className="gap-1.5 text-destructive" onClick={() => setDeleteTarget(selected)}>
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </Button>
                </div>
                <AlertDialogCancel className="mt-0">Close</AlertDialogCancel>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirm */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this feedback?</AlertDialogTitle>
            <AlertDialogDescription>
              This {deleteTarget?.rating}-star response will be permanently removed and will no longer count in the figures.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteTarget && remove.mutate(deleteTarget.id)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
