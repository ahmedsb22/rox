import { useState } from "react";
import { t } from "../lib/i18n";
import { store, useGcs } from "../lib/store";

/**
 * Sign-in overlay shown when the hub has authentication enabled and no valid
 * token is stored. On success the store reconnects the WebSocket with the token.
 */
export function Login() {
  const state = useGcs();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const locale = state.locale;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    await store.login(username, password);
    setBusy(false);
  };

  return (
    <div className="login-backdrop" role="dialog" aria-modal="true" aria-label={t(locale, "login.title")}>
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <span className="brand-name">KESTREL</span>
          <span className="brand-sub">{t(locale, "brand.sub")}</span>
        </div>
        <h1>{t(locale, "login.title")}</h1>
        <label className="login-field">
          <span>{t(locale, "login.username")}</span>
          <input
            autoFocus
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
          />
        </label>
        <label className="login-field">
          <span>{t(locale, "login.password")}</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "…" : t(locale, "login.submit")}
        </button>
      </form>
    </div>
  );
}