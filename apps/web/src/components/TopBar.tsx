"use client";
import Link from "next/link";
import { useAuth } from "@/lib/auth";

export function TopBar() {
  const { session, signOut } = useAuth();
  return (
    <header className="topbar">
      <Link href="/companies" className="brand">Reddit<span>Intel</span></Link>
      {session && (
        <div className="row">
          <span className="sub">{session.workspace.name}</span>
          <button className="btn btn-ghost" onClick={signOut}>Sign out</button>
        </div>
      )}
    </header>
  );
}
