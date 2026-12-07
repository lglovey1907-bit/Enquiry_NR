"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** Lets a signed-in staff member change their own password after confirming the current one. */
export default function ChangePassword({ email }: { email: string }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setOk("");
    if (password.length < 8) { setError("New password must be at least 8 characters."); return; }
    if (password !== confirm) { setError("The two new passwords don't match."); return; }
    if (password === current) { setError("The new password is the same as your current one."); return; }
    setBusy(true);
    const supabase = createClient();
    // Confirm the current password before changing it.
    const { error: authErr } = await supabase.auth.signInWithPassword({ email, password: current });
    if (authErr) { setBusy(false); setError("Your current password is incorrect."); return; }
    const { error: upErr } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (upErr) { setError(upErr.message); return; }
    setCurrent(""); setPassword(""); setConfirm("");
    setOk("Your password has been changed. Use it the next time you sign in.");
  }

  return (
    <section className="panel" style={{ maxWidth: 440 }}>
      <form onSubmit={onSubmit}>
        <label htmlFor="cur">Current password
          <input id="cur" type="password" autoComplete="current-password" required value={current} onChange={e => setCurrent(e.target.value)} />
        </label>
        <label htmlFor="pw">New password <span className="hint">At least 8 characters</span>
          <input id="pw" type="password" autoComplete="new-password" required value={password} onChange={e => setPassword(e.target.value)} />
        </label>
        <label htmlFor="pw2">Confirm new password
          <input id="pw2" type="password" autoComplete="new-password" required value={confirm} onChange={e => setConfirm(e.target.value)} />
        </label>
        {error && <div className="msg err" role="alert">{error}</div>}
        {ok && <div className="msg ok" role="status">{ok}</div>}
        <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
      </form>
    </section>
  );
}
