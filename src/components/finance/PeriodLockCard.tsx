import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Lock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { formatDate, monthEnd, todayLagos } from "@/lib/dates";

const db = supabase as any;

/** Month-end close: nothing dated on or before the lock can be posted or changed (fix B7). */
export function PeriodLockCard({ isAdmin }: { isAdmin: boolean }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  // Default to the end of last month, the usual close.
  const [through, setThrough] = useState(monthEnd(todayLagos(), -1));
  const [note, setNote] = useState("");

  const { data: lockedThrough = null } = useQuery<string | null>({
    queryKey: ["period-lock"],
    queryFn: async () => {
      const { data, error } = await db.from("period_locks").select("locked_through")
        .order("locked_through", { ascending: false }).limit(1);
      if (error) throw error;
      return data?.[0]?.locked_through ?? null;
    },
  });

  const lock = useMutation({
    mutationFn: async () => {
      if (!through) throw new Error("Choose the last day to close.");
      if (through >= todayLagos()) throw new Error("Close a day that has ended.");
      if (lockedThrough && through <= lockedThrough) throw new Error(`The books are already closed through ${formatDate(lockedThrough)}.`);
      const { error } = await db.from("period_locks").insert({ locked_through: through, note: note.trim() || null, locked_by: user?.id ?? null });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: "Books closed", description: `Nothing dated up to ${formatDate(through)} can be posted or changed.` });
      setNote("");
      qc.invalidateQueries({ queryKey: ["period-lock"] });
    },
    onError: (e: any) => toast({ title: "Could not close the period", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Lock className="h-4 w-4" /> Month-end close</CardTitle>
        <CardDescription>
          {lockedThrough
            ? `The books are closed through ${formatDate(lockedThrough)}. Nothing dated on or before that day can be posted, edited or reversed.`
            : "No period is closed yet. Close a month once its bank reconciliation is done; nothing dated in it can then be posted or changed."}
        </CardDescription>
      </CardHeader>
      {isAdmin && (
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="space-y-1"><Label className="text-xs" htmlFor="lock-through">Close through</Label>
            <DateInput id="lock-through" className="h-9 w-40" value={through} onChange={(e) => setThrough(e.target.value)} /></div>
          <div className="space-y-1 flex-1 min-w-[200px]"><Label className="text-xs" htmlFor="lock-note">Note</Label>
            <Input id="lock-note" className="h-9" value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: November reconciled" /></div>
          <Button variant="outline" onClick={() => lock.mutate()} disabled={lock.isPending}>
            {lock.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Close period
          </Button>
        </CardContent>
      )}
    </Card>
  );
}
