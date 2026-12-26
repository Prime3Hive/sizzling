import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTime } from "@/lib/dates";

interface HistoryRow {
  occurred_at: string; actor: string | null; actor_name: string | null;
  action: "INSERT" | "UPDATE" | "DELETE"; field: string | null;
  old_value: string | null; new_value: string | null;
}

const words = (field: string) => field.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const show = (v: string | null) => (v === null || v === "" ? "empty" : v.length > 80 ? `${v.slice(0, 80)}…` : v);

/** Who changed what on a finance record, when, with the old and new value (fix B7). */
export function RecordHistory({ table, recordId }: { table: string; recordId: string }) {
  const { data, isLoading, error } = useQuery<HistoryRow[]>({
    queryKey: ["record-history", table, recordId],
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("fn_record_history", { p_table: table, p_id: recordId });
      if (error) throw error;
      return data ?? [];
    },
    retry: false,
  });

  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (error) return <p className="text-sm text-muted-foreground">History is not available for this record.</p>;
  if (!data?.length) return <p className="text-sm text-muted-foreground">No changes have been recorded.</p>;

  return (
    <ul className="space-y-2 text-sm">
      {data.map((h, i) => (
        <li key={i} className="border-l-2 pl-3">
          <p className="text-xs text-muted-foreground">
            {formatDateTime(h.occurred_at)} · {h.actor_name ?? (h.actor ? "A user" : "The system")}
          </p>
          {h.action === "INSERT" ? <p>Created</p>
            : h.action === "DELETE" ? <p>Deleted</p>
            : <p className="break-words"><span className="font-medium">{words(h.field ?? "")}</span>: {show(h.old_value)} → {show(h.new_value)}</p>}
        </li>
      ))}
    </ul>
  );
}
