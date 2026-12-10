import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, isSupabaseConfigured } from "../../supabase";

// The signed-in user's app role ("admin" = the store owner, "staff", …), read
// from the Supabase session's app_metadata — the same source AdminAuthGate
// and the server (requireStaff) use. For showing or hiding owner-only parts
// of the dashboard; every owner-only endpoint checks the role again itself.

function roleOf(session: Session | null): string | null {
  const raw = (session?.user?.app_metadata as Record<string, unknown> | undefined)?.role;
  return typeof raw === "string" ? raw : session ? "customer" : null;
}

/** null until the session has loaded (and with no session). */
export function useAdminRole(): string | null {
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let live = true;
    supabase.auth.getSession().then(({ data }) => {
      if (live) setRole(roleOf(data.session));
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      if (live) setRole(roleOf(s));
    });
    return () => {
      live = false;
      sub.subscription.unsubscribe();
    };
  }, []);
  return role;
}
