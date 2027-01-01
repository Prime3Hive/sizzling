import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatMinor, sumMinor } from '@/lib/money';
import { Money } from "@/components/shell/ui";
import { Grow } from '@/components/charts/ChartMotion';

interface Expense {
  id: string;
  amount: number;
  amount_minor?: number | null;
  category: string;
  receipt_path: string | null;
}

/** Kobo for a row, falling back to the derived naira column for old data. */
const minorOf = (e: Expense): bigint =>
  BigInt(e.amount_minor ?? Math.round((Number(e.amount) || 0) * 100));

const getCategoryColor = (category: string) => {
  const colors: Record<string, string> = {
    'Proteins': 'bg-red-500/10 text-red-500 border-red-500/20',
    'Snacks': 'bg-orange-500/10 text-orange-500 border-orange-500/20',
    'Chefs Payment': 'bg-blue-500/10 text-blue-500 border-blue-500/20',
    'Waiters Payment': 'bg-green-500/10 text-green-500 border-green-500/20',
    'Miscellaneous': 'bg-purple-500/10 text-purple-500 border-purple-500/20',
  };
  return colors[category] || 'bg-muted text-muted-foreground';
};

const ExpenseSummary = ({ expenses }: { expenses: Expense[] }) => {
  if (expenses.length === 0) return null;

  // Summed in kobo so a category total never drifts by a fraction of a naira.
  const totalMinor = sumMinor(expenses.map(minorOf));
  const categoryMap = expenses.reduce((acc, e) => {
    const cat = e.category || 'Uncategorized';
    if (!acc[cat]) acc[cat] = { count: 0, minor: 0n };
    acc[cat].count += 1;
    acc[cat].minor += minorOf(e);
    return acc;
  }, {} as Record<string, { count: number; minor: bigint }>);
  const sorted = Object.entries(categoryMap).sort((a, b) => Number(b[1].minor - a[1].minor));

  return (
    <>
      <Card>
        <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 bg-muted rounded-lg">
              <p className="text-sm text-muted-foreground">Total expenses</p>
              <p className="text-2xl font-bold">{expenses.length}</p>
            </div>
            <div className="p-4 bg-muted rounded-lg">
              <p className="text-sm text-muted-foreground">Total amount</p>
              <p className="text-2xl font-bold"><Money amount={Number(totalMinor) / 100} /></p>
            </div>
            <div className="p-4 bg-muted rounded-lg">
              <p className="text-sm text-muted-foreground">With receipts</p>
              <p className="text-2xl font-bold">{expenses.filter(e => e.receipt_path).length}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Expense by category</CardTitle>
          <CardDescription>Breakdown of spending across categories</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {sorted.map(([category, data], i) => {
              const percentage = totalMinor > 0n ? (Number(data.minor) / Number(totalMinor)) * 100 : 0;
              return (
                <div key={category} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge variant="outline" className={getCategoryColor(category)}>{category}</Badge>
                      <span className="text-sm text-muted-foreground">({data.count} expense{data.count !== 1 ? 's' : ''})</span>
                    </div>
                    <div className="ml-auto text-right">
                      <span className="font-semibold tabular-nums">{formatMinor(data.minor)}</span>
                      <span className="text-sm text-muted-foreground ml-2">({percentage.toFixed(1)}%)</span>
                    </div>
                  </div>
                  <div className="w-full bg-muted rounded-full h-2">
                    <Grow order={i} className="bg-primary h-2 rounded-full" style={{ width: `${percentage}%` }} />
                  </div>
                </div>
              );
            })}
            <div className="border-t pt-4 mt-4 flex items-center justify-between font-semibold">
              <span>Grand total</span>
              <span className="text-lg">{formatMinor(totalMinor)}</span>
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
};

export default ExpenseSummary;
