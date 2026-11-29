import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { getCurrentUser, offlineAdminAllowed } from "@/lib/auth";

/**
 * Wrap admin-only pages with this component to enforce the admin role.
 * Renders nothing while checking, then either the children or redirects to login.
 * With no connection, an admin who checked in online on this device recently
 * is let in, so the till keeps working offline.
 */
export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<"checking" | "allowed" | "denied">("checking");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const user = await getCurrentUser().catch(() => null);
      if (cancelled) return;
      if (user?.role === "admin" || (!user && (await offlineAdminAllowed()))) {
        if (!cancelled) setStatus("allowed");
        return;
      }
      if (cancelled) return;
      setStatus("denied");
      navigate({ to: "/admin/login", replace: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  if (status !== "allowed") {
    return <div className="min-h-screen bg-background" />;
  }

  return <>{children}</>;
}
