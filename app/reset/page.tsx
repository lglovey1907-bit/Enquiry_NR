"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { createClient } from "@/lib/supabase/client";

type Step = "email" | "code" | "password";

function Reset() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  // Step 1 — send a 6-digit recovery code to an existing staff account.
  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true); setError(""); setInfo("");
    const { error } = await createClient().auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { shouldCreateUser: false },
    });
    setBusy(false);
    if (error) {
      if (error.status === 429) {
        setError("Too many codes requested. Wait a minute and try again.");
        return;
      }
      // shouldCreateUser:false returns this when no account exists for the email.
      if (/signups? not allowed/i.test(error.message)) {
        setError("No staff account is registered with this email. Check the address, or register first.");
        return;
      }
      setError(error.message);
      return;
    }
    setInfo(`We sent a 6-digit code to ${email.trim().toLowerCase()}. It is valid for 10 minutes.`);
    setStep("code");
  }

  // Step 2 — verify the code (this signs the account in so the password can be changed).
  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const { data, error } = await createClient().auth.verifyOtp({
      email: email.trim().toLowerCase(), token: code.trim(), type: "email",
    });
    setBusy(false);
    if (error || !data.user) {
      setError("That code is wrong or has expired. Check the latest email or send a new code.");
      return;
    }
    setInfo("");
    setStep("password");
  }

  // Step 3 — set the new password on the now-signed-in account.
  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 8) { setError("Password must be at least 8 characters."); return; }
    if (password !== confirm) { setError("The two passwords don't match."); return; }
    setBusy(true);
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      setBusy(false);
      setError("Your verification has expired. Start again with your email.");
      setStep("email"); setCode("");
      return;
    }
    const { error: pwErr } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (pwErr) { setError(pwErr.message); return; }
    // The code sign-in already put them in a valid session — take them to their home.
    router.replace("/staff");
    router.refresh();
  }

  const stepIndex = { email: 0, code: 1, password: 2 }[step];

  return (
    <main className="auth">
      <div className="panel">
        <div className="steps" aria-hidden="true">
          {[0, 1, 2].map(i => <span key={i} className={i <= stepIndex ? "on" : ""} />)}
        </div>
        <div>
          <h1>Reset your password</h1>
          <p className="lede">
            {step === "email" && "Step 1 of 3 · Enter your registered email to receive a verification code."}
            {step === "code" && "Step 2 of 3 · Enter the code from your email."}
            {step === "password" && "Step 3 of 3 · Choose a new password."}
          </p>
        </div>

        {info && <div className="msg info">{info}</div>}

        {step === "email" && (
          <form onSubmit={sendCode}>
            <label htmlFor="email">Email
              <input id="email" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} />
            </label>
            {error && <div className="msg err" role="alert">{error}</div>}
            <button className="btn" type="submit" disabled={busy}>{busy ? "Sending…" : "Send code"}</button>
          </form>
        )}

        {step === "code" && (
          <form onSubmit={verifyCode}>
            <label htmlFor="code">Verification code
              <input id="code" className="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                required value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} />
            </label>
            {error && <div className="msg err" role="alert">{error}</div>}
            <button className="btn" type="submit" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Verify"}</button>
            <p className="lede">
              Didn't get it? Check spam, or <button type="button" className="linkbtn" onClick={() => sendCode()} disabled={busy}>send a new code</button>.{" "}
              <button type="button" className="linkbtn" onClick={() => { setStep("email"); setCode(""); setInfo(""); setError(""); }}>Change email</button>
            </p>
          </form>
        )}

        {step === "password" && (
          <form onSubmit={savePassword}>
            <label htmlFor="pw">New password <span className="hint">At least 8 characters</span>
              <input id="pw" type="password" autoComplete="new-password" required value={password} onChange={e => setPassword(e.target.value)} />
            </label>
            <label htmlFor="pw2">Confirm new password
              <input id="pw2" type="password" autoComplete="new-password" required value={confirm} onChange={e => setConfirm(e.target.value)} />
            </label>
            {error && <div className="msg err" role="alert">{error}</div>}
            <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Update password"}</button>
          </form>
        )}

        <p className="lede">Remembered it? <Link href="/login">Back to sign in</Link></p>
      </div>
    </main>
  );
}

export default function ResetPage() {
  return <Suspense fallback={null}><Reset /></Suspense>;
}
