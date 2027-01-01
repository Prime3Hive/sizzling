import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { BarChart, Bar, XAxis, YAxis, LineChart, Line, PieChart, Pie, Cell } from "recharts";
import { TrendingDown, DollarSign, Package, Calendar } from "lucide-react";
import { formatNairaCompact } from "@/lib/currency";
import { todayLagos } from "@/lib/dates";
import { summariseUsage, type UsageMovement } from "@/lib/stockUsage";
import { Money } from "@/components/shell/ui";
import { useChartMotion } from "@/hooks/useChartMotion";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WINDOW_DAYS = 30;

interface UsageAnalyticsProps {
  /** Stock movements covering at least the last 30 days. */
  movements: UsageMovement[];
}

export function UsageAnalytics({ movements }: UsageAnalyticsProps) {
  const motion = useChartMotion();
  // Usage comes from the stock movement record: kitchen usage, materials used
  // in production and goods sold, net of reversals. See src/lib/stockUsage.ts.
  const usage = summariseUsage(movements, todayLagos(), WINDOW_DAYS);

  const dailyUsage = usage.days.map((d) => ({
    date: `${MONTHS[Number(d.date.slice(5, 7)) - 1]} ${d.date.slice(8, 10)}`,
    quantity: d.quantity,
    cost: d.cost,
  }));
  const topItems = [...usage.byItem].sort((a, b) => b.quantity - a.quantity).slice(0, 5);
  const categoryData = usage.byCategory;

  const totalUsageQuantity = usage.totalQuantity;
  const totalUsageCost = usage.totalCost;
  const avgDailyUsage = totalUsageQuantity / WINDOW_DAYS;
  const avgDailyCost = totalUsageCost / WINDOW_DAYS;

  const chartConfig = {
    quantity: { label: "Quantity", color: "hsl(var(--primary))" },
    cost: { label: "Cost", color: "hsl(var(--chart-2))" },
  };

  const pieColors = [
    "hsl(var(--chart-1))",
    "hsl(var(--chart-2))",
    "hsl(var(--chart-3))",
    "hsl(var(--chart-4))",
    "hsl(var(--chart-5))",
  ];

  return (
    <div className="space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-destructive/10">
                <TrendingDown className="h-5 w-5 text-destructive" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total usage (30d)</p>
                <p className="text-2xl font-bold">{totalUsageQuantity.toLocaleString()}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary/10">
                <DollarSign className="h-5 w-5 text-primary" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total cost (30d)</p>
                <p className="text-2xl font-bold"><Money amount={totalUsageCost} /></p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-secondary/50">
                <Package className="h-5 w-5 text-secondary-foreground" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Avg daily usage</p>
                <p className="text-2xl font-bold">{avgDailyUsage.toFixed(1)}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-accent">
                <Calendar className="h-5 w-5 text-accent-foreground" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Avg daily cost</p>
                <p className="text-2xl font-bold"><Money amount={avgDailyCost} /></p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Usage Trend Chart */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Daily usage trend</CardTitle>
          </CardHeader>
          <CardContent>
            <ChartContainer config={chartConfig} className="aspect-auto h-[300px] w-full">
              <LineChart data={dailyUsage}>
                <XAxis 
                  dataKey="date" 
                  tick={{ fontSize: 12 }} 
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line
                  type="monotone"
                  dataKey="quantity"
                  stroke="hsl(var(--primary))"
                  strokeWidth={2}
                  dot={false}
                  {...motion()}
                />
              </LineChart>
            </ChartContainer>
          </CardContent>
        </Card>

        {/* Cost by Category */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Cost by category</CardTitle>
          </CardHeader>
          <CardContent>
            <ChartContainer config={chartConfig} className="aspect-auto h-[300px] w-full">
              <PieChart>
                <Pie
                  data={categoryData}
                  dataKey="cost"
                  nameKey="category"
                  cx="50%"
                  cy="50%"
                  outerRadius={100}
                  label={({ category, percent }) => 
                    `${category} (${(percent * 100).toFixed(0)}%)`
                  }
                  labelLine={false}
                  {...motion()}
                >
                  {categoryData.map((entry, index) => (
                    <Cell key={entry.category} fill={pieColors[index % pieColors.length]} />
                  ))}
                </Pie>
                <ChartTooltip 
                  content={({ payload }) => {
                    if (payload && payload[0]) {
                      const data = payload[0].payload;
                      return (
                        <div className="bg-background border rounded-lg p-2 shadow-lg">
                          <p className="font-medium capitalize">{data.category}</p>
                          <p className="text-sm text-muted-foreground">
                            Cost: {formatNairaCompact(data.cost)}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            Quantity: {data.quantity.toLocaleString()}
                          </p>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
              </PieChart>
            </ChartContainer>
          </CardContent>
        </Card>
      </div>

      {/* Top Consumed Items */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Top consumed items (Last 30 days)</CardTitle>
        </CardHeader>
        <CardContent>
          <ChartContainer config={chartConfig} className="aspect-auto h-[300px] w-full">
            <BarChart data={topItems} layout="vertical">
              <XAxis type="number" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
              <YAxis 
                type="category" 
                dataKey="name" 
                tick={{ fontSize: 12 }} 
                tickLine={false} 
                axisLine={false}
                width={120}
              />
              <ChartTooltip 
                content={({ payload }) => {
                  if (payload && payload[0]) {
                    const data = payload[0].payload;
                    return (
                      <div className="bg-background border rounded-lg p-2 shadow-lg">
                        <p className="font-medium">{data.name}</p>
                        <p className="text-sm text-muted-foreground">
                          Quantity: {data.quantity.toLocaleString()}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          Total Cost: {formatNairaCompact(data.cost)}
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Bar dataKey="quantity" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} {...motion()} />
            </BarChart>
          </ChartContainer>
        </CardContent>
      </Card>

      {/* Category Breakdown Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Category usage summary</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-3 px-4 font-medium text-muted-foreground">Category</th>
                  <th className="text-right py-3 px-4 font-medium text-muted-foreground">Total quantity</th>
                  <th className="text-right py-3 px-4 font-medium text-muted-foreground">Total cost</th>
                  <th className="text-right py-3 px-4 font-medium text-muted-foreground">Avg per day</th>
                  <th className="text-right py-3 px-4 font-medium text-muted-foreground">% of Total</th>
                </tr>
              </thead>
              <tbody>
                {categoryData.map((cat) => (
                  <tr key={cat.category} className="border-b last:border-0">
                    <td className="py-3 px-4">
                      <span className="inline-flex items-center gap-2 px-2 py-1 rounded-full text-sm font-medium capitalize bg-secondary text-secondary-foreground">
                        {cat.category}
                      </span>
                    </td>
                    <td className="text-right py-3 px-4 font-medium">
                      {cat.quantity.toLocaleString()}
                    </td>
                    <td className="text-right py-3 px-4 font-medium">
                      {formatNairaCompact(cat.cost)}
                    </td>
                    <td className="text-right py-3 px-4 text-muted-foreground">
                      {(cat.quantity / 30).toFixed(1)}
                    </td>
                    <td className="text-right py-3 px-4 text-muted-foreground">
                      {totalUsageCost > 0 ? ((cat.cost / totalUsageCost) * 100).toFixed(1) : 0}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
