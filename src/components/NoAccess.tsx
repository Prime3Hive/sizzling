import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Shown in place of a page the signed-in person is not allowed to open, for
 * example when they follow an old link or type the address. It says so
 * plainly: sending them to Home without a word looked like a broken link.
 */
export default function NoAccess() {
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-16 text-center">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <Lock className="h-6 w-6" aria-hidden />
      </span>
      <h1 className="font-display text-2xl font-bold">You don’t have access to this page</h1>
      <p className="text-sm text-muted-foreground">
        Your role doesn’t include it. If you need it for your work, ask an administrator to check your access
        in People &amp; access.
      </p>
      <Button asChild><Link to="/dashboard">Go to Home</Link></Button>
    </div>
  );
}
