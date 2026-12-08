"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api, getToken, setToken } from "./api";
import type { User, Workspace } from "./types";

interface Session { user: User; workspaces: Workspace[]; workspace: Workspace }
interface Ctx { session: Session | null; loading: boolean; signIn: (token: string) => Promise<void>; signOut: () => void }

const AuthContext = createContext<Ctx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!getToken()) { setSession(null); setLoading(false); return; }
    try {
      const me = await api<{ user: User; workspaces: Workspace[] }>("/auth/me");
      setSession(me.workspaces[0] ? { ...me, workspace: me.workspaces[0] } : null);
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const signIn = useCallback(async (token: string) => { setToken(token); setLoading(true); await load(); }, [load]);
  const signOut = useCallback(() => { setToken(null); setSession(null); window.location.href = "/login"; }, []);

  return <AuthContext.Provider value={{ session, loading, signIn, signOut }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}

/** Redirects to /login when signed out; returns the session once available. */
export function useRequireSession(): Session | null {
  const { session, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !session) router.replace("/login"); }, [loading, session, router]);
  return session;
}
