import { Link, useLocation } from "react-router-dom";
import { Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shell/ui";

/** An address that matches no page. Shown inside the app shell, so the menu is still there. */
const NotFound = () => {
  const { pathname } = useLocation();
  return (
    <div>
      <h1 className="sr-only">Page not found</h1>
      <EmptyState
        icon={Compass}
        tone="neutral"
        title="This page does not exist"
        body={<>Nothing lives at <span className="break-all font-medium text-foreground">{pathname}</span>. The link may be old or mistyped.</>}
        action={<Button asChild><Link to="/dashboard">Back to home</Link></Button>}
      />
    </div>
  );
};

export default NotFound;
