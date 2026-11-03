import { useState } from "react";
import { supabase } from "../session";
import { AsciiField } from "./AsciiField";
import { OrbitScene } from "./OrbitScene";

/** Sign in or create an account (email + password, or a one-time email link, or Google). */
export function AuthScreen({ onSignedIn }: { onSignedIn: () => void }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const sb = supabase()!;

  const run = async (fn: () => Promise<{ error: { message: string } | null } & Record<string, unknown>>, success?: string) => {
    setBusy(true);
    setNote(null);
    try {
      const { error, data } = (await fn()) as { error: { message: string } | null; data?: { session?: unknown } };
      if (error) return setNote({ kind: "error", text: error.message });
      if (data?.session) return onSignedIn();
      if (success) setNote({ kind: "info", text: success });
    } finally {
      setBusy(false);
    }
  };

  const submit = () =>
    mode === "signin"
      ? run(() => sb.auth.signInWithPassword({ email, password }))
      : run(() => sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } }), "Check your inbox to confirm your email, then sign in.");

  return (
    <div className="home">
      <AsciiField />
      <div className="home-card auth-card">
        <OrbitScene size={110} planes={4} />
        <span className="tag"><span className="tag-dot" />CAMPAIGN AGENT</span>
        <h1 className="home-title">Orbit</h1>
        <p className="home-sub">{mode === "signin" ? "Welcome back. Sign in to your campaigns." : "Create your account. Bring your brand, Orbit keeps everything on it."}</p>

        <form className="auth-form" onSubmit={(e) => (e.preventDefault(), void submit())}>
          <input type="email" autoComplete="email" placeholder="Work email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} placeholder="Password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button className="btn-orbit" disabled={busy || !email || password.length < 8}>{busy ? "One moment…" : mode === "signin" ? "Sign in" : "Create account"}</button>
        </form>

        <div className="auth-alt">
          <button className="link-btn" disabled={busy || !email} onClick={() => void run(() => sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } }), "We sent you a sign-in link. Open it on this device.")}>
            Email me a sign-in link instead
          </button>
          <span className="muted">·</span>
          <button className="link-btn" disabled={busy} onClick={() => void run(() => sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin } }))}>
            Continue with Google
          </button>
        </div>

        {note && <div className={`auth-note ${note.kind}`}>{note.text}</div>}

        <div className="auth-switch">
          {mode === "signin" ? "New to Orbit?" : "Already have an account?"}{" "}
          <button className="link-btn" onClick={() => (setMode(mode === "signin" ? "signup" : "signin"), setNote(null))}>{mode === "signin" ? "Create an account" : "Sign in"}</button>
        </div>
      </div>
    </div>
  );
}
