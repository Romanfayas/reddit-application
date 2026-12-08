"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { signIn } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === "login" ? { email: form.email, password: form.password } : form;
      const res = await api<{ token: string }>(`/auth/${mode}`, { method: "POST", body });
      await signIn(res.token);
      router.replace("/companies");
    } catch (err) {
      setError(err instanceof ApiError && err.details?.length ? err.details.map((d) => `${d.path}: ${d.message}`).join("; ") : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container">
      <form className="card stack auth" onSubmit={submit}>
        <h1>{mode === "login" ? "Sign in" : "Create your workspace"}</h1>
        {mode === "register" && (
          <label>Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></label>
        )}
        <label>Email<input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" /></label>
        <label>Password<input required type="password" minLength={mode === "register" ? 8 : 1} value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
        {error && <div className="error">{error}</div>}
        <button className="btn" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
        <div className="sub">
          {mode === "login" ? <>No account? <Link href="/register">Create one</Link></> : <>Have an account? <Link href="/login">Sign in</Link></>}
        </div>
      </form>
    </main>
  );
}
