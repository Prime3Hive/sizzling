import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Loader2, Table2 } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { exportTable, type ExportFormat, type ExportTableSpec } from '@/lib/exportTable';
import { logExport } from '@/lib/exportLog';
import { warmExport } from '@/lib/exportLibs';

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
      // Fetch the PDF or Excel writer while the audit log is being written,
      // not after it: on a phone each is a wait of its own.
      warmExport(format);
      await logExport(spec.title, format, spec.rows.length);
      const result = await exportTable(format, spec);
      // 'ready': the phone is showing its own "Your file is ready" sheet.
      if (result === 'downloaded') {
        const name = format === 'pdf' ? 'PDF' : format === 'xlsx' ? 'Excel' : 'CSV';
        toast({ title: `${spec.title} exported`, description: `Downloaded as ${name}.` });
      }
    } catch (err) {
      console.error('Export failed', err);
      // Our own messages (audit log, export tool not loaded) say what to do.
      const ours = err instanceof Error && /audit log|export tool/.test(err.message);
      toast({ title: 'Export failed', description: ours ? (err as Error).message : 'The file could not be made. Try again.', variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  return (
    // Opening the menu is the signal that a file is wanted: start fetching the
    // PDF writer now, so it is usually there by the time a format is picked.
    <DropdownMenu onOpenChange={(open) => { if (open) warmExport('pdf'); }}>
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
