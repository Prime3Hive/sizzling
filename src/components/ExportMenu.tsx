import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Loader2, Table2 } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { exportTable, type ExportFormat, type ExportTableSpec } from '@/lib/exportTable';
import { logExport } from '@/lib/exportLog';

/**
 * The one export control: PDF, Excel and CSV of whatever table is on screen.
 *
 * Pass `table` as a function so the rows are read when the person picks a
 * format, and always match the filters showing at that moment.
 *
 *   <ExportMenu table={() => ({ title: 'Payments received', subtitle, columns, rows })} />
 */
export function ExportMenu<T>({
  table, disabled, label = 'Export', variant = 'outline', size, className,
}: {
  table: ExportTableSpec<T> | (() => ExportTableSpec<T>);
  disabled?: boolean;
  label?: string;
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  className?: string;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<ExportFormat | null>(null);

  const run = async (format: ExportFormat) => {
    if (busy) return;
    setBusy(format);
    try {
      const spec = typeof table === 'function' ? table() : table;
      await logExport(spec.title, format, spec.rows.length);
      await exportTable(format, spec);
      const name = format === 'pdf' ? 'PDF' : format === 'xlsx' ? 'Excel' : 'CSV';
      toast({ title: `${spec.title} exported`, description: `Downloaded as ${name}.` });
    } catch (err) {
      console.error('Export failed', err);
      const recorded = err instanceof Error && err.message.includes('audit log');
      toast({ title: 'Export failed', description: recorded ? (err as Error).message : 'The file could not be made. Try again.', variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size={size} className={className} disabled={disabled || !!busy}>
          {busy
            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
            : <Download className="mr-2 h-4 w-4" aria-hidden />}
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onSelect={() => run('pdf')}>
          <FileText className="mr-2 h-4 w-4" aria-hidden />PDF
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run('xlsx')}>
          <FileSpreadsheet className="mr-2 h-4 w-4" aria-hidden />Excel
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run('csv')}>
          <Table2 className="mr-2 h-4 w-4" aria-hidden />CSV
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default ExportMenu;
