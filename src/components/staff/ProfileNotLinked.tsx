import { useState } from 'react';
import { UserRoundX } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * What someone sees wherever their own staff record is needed (Me, My profile,
 * My payslip) while their login is not linked to one. One message and one
 * action everywhere: ask an administrator to link it.
 *
 * `heading` is the page's own name, so the page still has a level 1 heading;
 * leave it out when the page already has one (Me).
 */
export function ProfileNotLinked({ heading, className }: { heading?: string; className?: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const request = async () => {
    if (!user) return;
    setSending(true);
    try {
      const { data: admins, error } = await supabase
        .from('user_roles').select('user_id').eq('role', 'admin').eq('role_status', 'approved');
      if (error) throw error;
      const who = user.user_metadata?.full_name || user.email || 'A user';
      const rows = (admins ?? []).map((a) => ({
        user_id: a.user_id,
        title: 'Profile assignment request',
        message: `${who} has requested to be linked to a staff profile.`,
        type: 'info',
        related_id: user.id,
      }));
      if (rows.length) {
        const { error: sendError } = await supabase.from('notifications').insert(rows);
        if (sendError) throw sendError;
      }
      setSent(true);
      toast({ title: 'Request sent', description: 'An administrator has been asked to link your account.' });
    } catch {
      toast({ title: 'The request could not be sent', description: 'Try again, or tell HR or an administrator.', variant: 'destructive' });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className={cn('flex flex-col items-center gap-3 rounded-2xl border bg-card px-6 py-10 text-center', className)}>
      {heading && <h1 className="sr-only">{heading}</h1>}
      <span className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <UserRoundX className="h-7 w-7" aria-hidden />
      </span>
      <h2 className="font-display text-xl font-bold">Your account isn’t linked to a staff profile yet</h2>
      <p className="max-w-md text-sm text-muted-foreground">
        Payslips, leave balances and your personal details appear once an administrator links this login to your staff record.
      </p>
      <Button onClick={request} disabled={sending || sent}>
        {sent ? 'Request sent' : sending ? 'Sending…' : 'Request profile assignment'}
      </Button>
    </section>
  );
}
