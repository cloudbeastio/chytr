"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useLayoutEffect, useState } from "react";
import {
  callbackNeedsPassword,
  readLoginCallback,
  readLoginCallbackError,
  runLoginCallback,
  safeNextPath,
  type LoginCallbackClient,
} from "@/lib/auth/loginCallback";
import { createClient } from "@/lib/supabase/client";
import { LoginChrome } from "@/components/LoginChrome";

type Step = "email" | "code" | "confirming" | "set-password";

function callbackClient(): LoginCallbackClient {
  const sb = createClient();
  return {
    exchangeCodeForSession: (code) => sb.auth.exchangeCodeForSession(code),
    verifyOtp: ({ token_hash, type }) => sb.auth.verifyOtp({ token_hash, type }),
    setSession: (tokens) => sb.auth.setSession(tokens),
  };
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const nextParam = params.get("next");
  const next = nextParam ? safeNextPath(nextParam) : "/";
  const queryCallback = Boolean(params.get("code") || params.get("token_hash"));
  const [step, setStep] = useState<Step>(queryCallback ? "confirming" : "email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(queryCallback);

  useLayoutEffect(() => {
    const href = window.location.href;
    const cb = readLoginCallback(href);
    if (!cb) {
      const callbackError = readLoginCallbackError(href);
      if (callbackError) setError(callbackError);
      return;
    }
    let cancelled = false;
    setStep("confirming");
    setBusy(true);
    setError(null);
    void runLoginCallback(href, callbackClient())
      .then((done) => {
        if (cancelled || !done) return;
        window.history.replaceState({}, "", "/login");
        if (callbackNeedsPassword(done)) {
          setStep("set-password");
          return;
        }
        router.replace(next);
        router.refresh();
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error("[login] callback failed", message);
        setError(message);
        setStep("email");
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [next, router]);

  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const trimmed = email.trim();
      if (!trimmed) throw new Error("Enter your email.");
      const sb = createClient();
      const { error: authErr } = await sb.auth.signInWithOtp({
        email: trimmed,
        options: { shouldCreateUser: false },
      });
      if (authErr) throw authErr;
      setStep("code");
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const token = code.trim();
      if (!token) throw new Error("Enter the 6-digit code.");
      const sb = createClient();
      const { error: authErr } = await sb.auth.verifyOtp({
        email: email.trim(),
        token,
        type: "email",
      });
      if (authErr) throw authErr;
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (password.length < 8) throw new Error("Password must be at least 8 characters.");
      const sb = createClient();
      const { error: authErr } = await sb.auth.updateUser({ password });
      if (authErr) throw authErr;
      router.replace(next);
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[login] set password failed", message);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  function continueSignedIn() {
    router.replace(next);
    router.refresh();
  }

  return (
    <LoginChrome>
      <div className="login-wrap">
        <div className="login-card">
          <h1>Sign in</h1>
          <p>
          {step === "set-password"
            ? "Choose a password, or continue with email codes."
            : step === "confirming"
              ? "Confirming your invite…"
              : "We'll email you a one-time code — same as auth-pages."}
        </p>
        {error ? <div className="error">{error}</div> : null}

        {step === "email" ? (
          <form onSubmit={(e) => void sendCode(e)}>
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              autoComplete="username"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send code"}
            </button>
          </form>
        ) : null}

        {step === "code" ? (
          <form onSubmit={(e) => void verifyCode(e)}>
            <p style={{ marginBottom: "0.75rem", opacity: 0.8, fontSize: "0.9rem" }}>
              Code sent to <strong>{email.trim()}</strong> — check your inbox.
            </p>
            <label htmlFor="otp">6-digit code</label>
            <input
              id="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
            />
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? "Verifying…" : "Verify"}
            </button>
            <button
              type="button"
              className="btn btn-ghost login-secondary"
              disabled={busy}
              onClick={() => {
                setStep("email");
                setError(null);
                setCode("");
              }}
            >
              ← Use a different email
            </button>
          </form>
        ) : null}

        {step === "set-password" ? (
          <form onSubmit={(e) => void savePassword(e)}>
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              required
              autoFocus
            />
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? "Saving…" : "Set password"}
            </button>
            <button
              type="button"
              className="btn btn-ghost login-secondary"
              disabled={busy}
              onClick={continueSignedIn}
            >
              Continue without a password
            </button>
          </form>
        ) : null}
        </div>
      </div>
    </LoginChrome>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <LoginChrome>
          <div className="login-wrap">
            <div className="login-card empty">Loading…</div>
          </div>
        </LoginChrome>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
