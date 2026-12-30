// Messages worth keeping: written once, used again from "New message".

import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { FileText, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/shell/ui';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { plural } from '@/lib/utils';
import { renderSample, smsLength } from '@/lib/sms';
import { smsDb, useRefreshSms, type SmsAccess, type SmsTemplate } from '@/hooks/useSms';
import { MessageEditor } from './MessageEditor';
import type { ComposerPreset } from './SmsComposer';

export function SmsTemplates({ templates, loading, access, onCompose }: {
  templates: SmsTemplate[]; loading: boolean; access: SmsAccess; onCompose: (preset?: ComposerPreset) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshSms();
  const [form, setForm] = React.useState<{ id?: string; name: string; body: string } | null>(null);
  const [removing, setRemoving] = React.useState<SmsTemplate | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!form) return;
      if (!form.name.trim()) throw new Error('Give the template a name.');
      if (!form.body.trim()) throw new Error('Write the message.');
      const row = { name: form.name.trim(), body: form.body.trim() };
      const res = form.id
        ? await smsDb.from('sms_templates').update({ ...row, updated_at: new Date().toISOString() }).eq('id', form.id)
        : await smsDb.from('sms_templates').insert({ ...row, created_by: user?.id ?? null });
      if (res.error) throw res.error;
    },
    onSuccess: () => { toast({ title: 'Template saved' }); setForm(null); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not save', description: e.message, variant: 'destructive' }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => { const { error } = await smsDb.from('sms_templates').delete().eq('id', id); if (error) throw error; },
    onSuccess: () => { toast({ title: 'Template deleted' }); refresh(); },
    onError: (e: Error) => toast({ title: 'Could not delete', description: e.message, variant: 'destructive' }),
  });

  if (loading) return <Skeleton className="h-48 w-full" />;

  return (
    <div className="space-y-4">
      {access.send && templates.length > 0 && (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setForm({ name: '', body: '' })}><Plus className="mr-2 h-4 w-4" aria-hidden />New template</Button>
        </div>
      )}

      {templates.length === 0 ? (
        <EmptyState icon={FileText} tone="neutral" title="No templates yet"
          body="Save a message you send often, such as a thank-you or a price update, and start from it next time."
          action={access.send ? <Button onClick={() => setForm({ name: '', body: '' })}>New template</Button> : undefined} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="min-w-0 truncate font-bold">{t.name}</h3>
                <span className="shrink-0 text-xs text-muted-foreground">{plural(smsLength(renderSample(t.body)).pages, 'page')}</span>
              </div>
              <p className="line-clamp-4 flex-1 whitespace-pre-wrap text-sm text-muted-foreground">{t.body}</p>
              {access.send && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onCompose({ title: t.name, body: t.body })}>Use</Button>
                  <Button size="sm" variant="ghost" onClick={() => setForm({ ...t })}>Edit</Button>
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setRemoving(t)}>Delete</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? 'Edit template' : 'New template'}</DialogTitle>
            <DialogDescription>Each person's own details are filled in when it is sent.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="space-y-1">
                <Label htmlFor="tpl-name">Name</Label>
                <Input id="tpl-name" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Thank you" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-body">Message</Label>
                <MessageEditor id="tpl-body" value={form.body} onChange={(body) => setForm({ ...form, body })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}
        title={`Delete "${removing?.name ?? ''}"?`} description="Messages already sent from it are kept." confirmLabel="Delete"
        onConfirm={() => { if (removing) remove.mutate(removing.id); setRemoving(null); }} />
    </div>
  );
}
