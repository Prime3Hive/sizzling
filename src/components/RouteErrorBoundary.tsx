import React from 'react';
import * as Sentry from '@sentry/react';
import { Button } from '@/components/ui/button';

/**
 * Keeps a crash inside the page that caused it. Without this, an error in one
 * screen reached the boundary around the whole app and replaced the menu and
 * everything else with "Something went wrong".
 *
 * Give it a `resetKey` that changes on navigation so moving to another page
 * clears the error.
 */
export class RouteErrorBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: unknown) { Sentry.captureException(error); }

  componentDidUpdate(prev: { resetKey: string }) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-16 text-center">
        <h1 className="font-display text-2xl font-bold">This page hit a problem</h1>
        <p className="text-sm text-muted-foreground">
          It has been reported. The rest of the portal still works: use the menu, or try this page again.
        </p>
        <Button onClick={() => this.setState({ failed: false })}>Try again</Button>
      </div>
    );
  }
}
