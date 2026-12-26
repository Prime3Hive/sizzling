import { Button } from "@/components/ui/button";
import { ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { UsageAnalytics } from "@/components/inventory/UsageAnalytics";
import { useUsageMovements } from "@/hooks/useUsageMovements";

const Analytics = () => {
  const navigate = useNavigate();
  // The same stock movements the Inventory page and the home alert read.
  const { data: movements = [], isLoading, error } = useUsageMovements(30);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => navigate("/business")} aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Stock usage</h1>
          <p className="text-muted-foreground mt-1">
            Stock used in the kitchen, in production and in sales over the last 30 days
          </p>
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">Usage could not be loaded. Refresh the page to try again.</p>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">Loading usage…</p>
      ) : (
        <UsageAnalytics movements={movements} />
      )}
    </div>
  );
};

export default Analytics;
