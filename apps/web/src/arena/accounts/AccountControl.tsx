import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, LogIn, LogOut, Trash2 } from "lucide-react";
import { AgeGate, PrivacyLink } from "../../site/AgeCheck";
import { CopyButton, Sheet, toast } from "../../site/ui";
import { rememberPlayer, setMe, useMe } from "../../site/me";
import { clearSocialIdentity, readSocialIdentity, writeSocialIdentity } from "../socialClient";
import { storage } from "../client";
import {
  AccountApiError, createGoogleChallenge, deleteAccount, finishGoogleSignIn, forgetAccount, forgetAccountDevice, getAccountSession, getProviderConfig, loginAccount, logoutAccount,
  onAccountChange, recoverAccount, registerAccount, rememberAccount, rememberedAccount, rotateAccountRecovery, updateAccountTag,
  type AccountSession, type ClubAccount, type ProviderConfig,
} from "./accountClient";
import "./accounts.css";

type GoogleApi = {
  accounts: { id: {
    initialize(input: { client_id: string; nonce: string; callback: (response: { credential?: string }) => void; auto_select: boolean; cancel_on_tap_outside: boolean }): void;
    renderButton(element: HTMLElement, options: { theme: string; size: string; shape: string; text: string; width: number }): void;
  } };
};
declare global { interface Window { google?: GoogleApi } }

let googleScript: Promise<void> | null = null;
const loadGoogleScript = () => {
  if (window.google?.accounts.id) return Promise.resolve();
  if (googleScript) return googleScript;
  googleScript = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => window.google?.accounts.id ? resolve() : reject(new Error("Google sign-in did not initialize."));
    script.onerror = () => reject(new Error("Google sign-in could not load."));
    document.head.appendChild(script);
  }).catch((error) => { googleScript = null; throw error; });
  return googleScript;
};

function GoogleSignIn({ clientId, linkToken, onSession, onError }: {
  clientId: string;
  linkToken?: string;
  onSession: (session: AccountSession) => void;
  onError: (message: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [preparing, setPreparing] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setPreparing(true);
    void Promise.all([loadGoogleScript(), createGoogleChallenge()]).then(([, challenge]) => {
      if (cancelled || !host.current || !window.google) return;
      host.current.replaceChildren();
      window.google.accounts.id.initialize({
        client_id: clientId,
        nonce: challenge.nonce,
        auto_select: false,
        cancel_on_tap_outside: true,
        callback: ({ credential }) => {
          if (!credential) { onError("Google did not return a sign-in credential."); setAttempt((value) => value + 1); return; }
          void finishGoogleSignIn(credential, challenge.state, linkToken).then(onSession).catch((failure: unknown) => {
            onError(failure instanceof Error ? failure.message : "Google sign-in failed.");
            setAttempt((value) => value + 1);
          });
        },
      });
      window.google.accounts.id.renderButton(host.current, {
        theme: "filled_blue", size: "large", shape: "pill", text: linkToken ? "continue_with" : "signin_with", width: 280,
      });
      setPreparing(false);
    }).catch((failure: unknown) => {
      setPreparing(false);
      onError(failure instanceof Error ? failure.message : "Google sign-in is unavailable.");
    });
    return () => { cancelled = true; };
  }, [attempt, clientId, linkToken, onError, onSession]);
  return <div className="acct-google">{preparing && <div className="skel" />}<div ref={host} /></div>;
}

/** The signed-in account, kept in step with other tabs and checked with the server once. */
export function useAccount() {
  const [account, setAccount] = useState(rememberedAccount);
  useEffect(() => onAccountChange(() => setAccount((now) => { const next = rememberedAccount(); return JSON.stringify(now) === JSON.stringify(next) ? now : next; })), []);
  useEffect(() => {
    const identity = readSocialIdentity();
    if (!identity?.profileId || !rememberedAccount()) return;
    void getAccountSession(identity.token).then((session) => rememberAccount(session.account), (failure: unknown) => { if (failure instanceof AccountApiError && failure.status === 401) forgetAccount(); });
  }, []);
  return account;
}
const messageOf = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;
const tokenOf = () => readSocialIdentity()?.token;
/** The account's name follows the player it tracks, so everything that shows it follows too. */
const applyAccount = (account: ClubAccount) => { rememberAccount(account); storage.set("name", account.displayName); };
function applySession(session: AccountSession) {
  if (!session.credential?.token || session.account.profileId !== session.credential.profileId) throw new Error("Could not sign in. Try again.");
  const previous = readSocialIdentity();
  if (previous?.profileId && previous.profileId !== session.credential.profileId) { try { localStorage.setItem(`draft-royale:previous-profile:${previous.profileId}`, JSON.stringify(previous)); } catch { /* Best effort. */ } }
  writeSocialIdentity(session.credential); applyAccount(session.account);
  if (session.account.tag) { const player = { tag: session.account.tag, name: session.account.displayName }; setMe(player); rememberPlayer(player); }
}
async function saveTag(tag: string) {
  const token = tokenOf(); if (!token) return;
  const { account } = await updateAccountTag(token, tag); applyAccount(account);
}
const useProviders = () => {
  const [providers, setProviders] = useState<ProviderConfig | null>(null);
  useEffect(() => { let live = true; void getProviderConfig().then((value) => live && setProviders(value), () => undefined); return () => { live = false; }; }, []);
  return providers?.google.enabled && providers.google.clientId ? providers.google.clientId : null;
};

type Mode = "login" | "register" | "recover";
const TITLES: Record<Mode, string> = { login: "Sign in", register: "Create account", recover: "Reset password" };
/** Signing in with Google can also make an account, so the age question comes before either. */
export function SignInSheet({ onClose }: { onClose: () => void }) { return <AgeGate onClose={onClose}><SignInForm onClose={onClose} /></AgeGate>; }
function SignInForm({ onClose }: { onClose: () => void }) {
  const me = useMe(); const google = useProviders();
  const [mode, setMode] = useState<Mode>("login"); const [name, setName] = useState(""); const [password, setPassword] = useState(""); const [code, setCode] = useState(""); const [claim, setClaim] = useState(false);
  const [pending, setPending] = useState(false); const [error, setError] = useState(""); const [recovery, setRecovery] = useState("");
  const [already] = useState(() => Boolean(rememberedAccount())); useEffect(() => { if (already) onClose(); }, [already, onClose]);
  const change = (next: Mode) => { setMode(next); setPassword(""); setCode(""); setClaim(false); setError(""); };
  const accept = useCallback(async (session: AccountSession, created: boolean) => {
    applySession(session);
    // A new account starts with the player already on this device, so its history is there from the first visit.
    if (created && me && !session.account.tag) await saveTag(me.tag).catch(() => undefined);
    if (session.recoveryCode) setRecovery(session.recoveryCode); else { toast(`Signed in as ${rememberedAccount()?.displayName ?? session.account.displayName}`); onClose(); }
  }, [me, onClose]);
  const onGoogle = useCallback((session: AccountSession) => { void accept(session, true).catch((failure) => setError(messageOf(failure, "Google sign-in failed."))); }, [accept]);
  const submit = async () => {
    if (pending) return;
    setPending(true); setError("");
    try { await accept(mode === "register" ? await registerAccount(name, password, claim ? code : undefined) : mode === "recover" ? await recoverAccount(name, code, password) : await loginAccount(name, password), mode === "register"); }
    catch (failure) { if (failure instanceof AccountApiError && failure.code === "ACCOUNT_CLAIM_REQUIRED") setClaim(true); setError(messageOf(failure, "Could not sign in. Try again.")); }
    finally { setPending(false); }
  };
  if (recovery) return <RecoverySheet code={recovery} onDone={onClose} />;
  if (already) return null;
  return <Sheet title={TITLES[mode]} onClose={onClose}>
    {google && mode !== "recover" && <><GoogleSignIn clientId={google} onSession={onGoogle} onError={setError} /><div className="acct-or"><span>or</span></div></>}
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="acct-field">Name<input value={name} maxLength={32} autoComplete="username" autoCapitalize="off" onChange={(event) => setName(event.target.value)} required autoFocus={!google} /></label>
      {(mode === "recover" || claim) && <label className="acct-field">{claim ? "Reset code" : "Recovery code"}<input value={code} maxLength={100} autoComplete="off" onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder={claim ? "DR-RESET-" : "DR-"} required /></label>}
      <label className="acct-field">{mode === "recover" ? "New password" : "Password"}<input type="password" minLength={mode === "login" ? undefined : 12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder={mode === "login" ? "" : "12 characters or more"} required /></label>
      {error && <p className="small loss" role="alert">{error}</p>}
      <button className="btn gold big" disabled={pending}>{pending ? "One moment" : TITLES[mode]}</button>
      {mode !== "login" && <p className="small faint">Not your Supercell password.</p>}
    </form>
    <div className="row spread acct-modes">{mode === "login" ? <><button onClick={() => change("register")}>Create account</button><button onClick={() => change("recover")}>Forgot password?</button></> : <button onClick={() => change("login")}>Sign in instead</button>}</div>
    <PrivacyLink />
  </Sheet>;
}
function RecoverySheet({ code, onDone }: { code: string; onDone: () => void }) {
  // Shown once, so a stray tap outside must not lose it.
  return <Sheet title="Recovery code" onClose={() => undefined}><p className="dim">Resets your password. Shown once.</p><code className="acct-code">{code}</code><div className="row"><CopyButton text={code} /><button className="btn gold" style={{ flex: 1 }} onClick={onDone}>I saved it</button></div></Sheet>;
}

function DeleteSheet({ account, onClose, onDeleted }: { account: ClubAccount; onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState(""); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const submit = async () => {
    const token = tokenOf(); if (pending || !token) return;
    setPending(true); setError("");
    try { await deleteAccount(token, account.passwordEnabled ? password : undefined); onDeleted(); }
    catch (failure) { setError(messageOf(failure, "Could not delete the account.")); setPending(false); }
  };
  return <Sheet title="Delete account?" onClose={onClose}><form className="stack" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <p className="dim">Erases your sign-in, friends and synced decks. This cannot be undone. Decks saved in this browser stay.</p>
    {account.passwordEnabled && <label className="acct-field">Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>}
    {error && <p className="small loss" role="alert">{error}</p>}
    <div className="row"><button className="btn" type="button" style={{ flex: 1 }} onClick={onClose}>Keep it</button><button className="btn loss" style={{ flex: 1 }} disabled={pending}>{pending ? "Deleting" : "Delete account"}</button></div>
  </form></Sheet>;
}

/** Leaves nothing of the account or friend profile on this device. */
export const forgetHere = () => { clearSocialIdentity(); forgetAccountDevice(); storage.set("name", "Player"); forgetAccount(); };

/** The account section of the Me page. An account only carries decks and friends between devices. */
export function AccountPanel({ account, onSignIn }: { account: ClubAccount | null; onSignIn: () => void }) {
  const me = useMe(); const google = useProviders(); const token = tokenOf();
  const [pending, setPending] = useState(false); const [error, setError] = useState(""); const [recovery, setRecovery] = useState(""); const [password, setPassword] = useState<string | null>(null); const [deleting, setDeleting] = useState(false);
  const act = async (work: () => Promise<unknown>, fallback: string) => { setPending(true); setError(""); try { await work(); } catch (failure) { setError(messageOf(failure, fallback)); } finally { setPending(false); } };
  const linked = useCallback((session: AccountSession) => { applySession(session); toast("Google connected"); }, []);
  const signOut = () => act(async () => {
    try { if (token) await logoutAccount(token); } catch (failure) { if (!(failure instanceof AccountApiError && failure.status === 401)) throw failure; }
    forgetHere(); toast("Signed out");
  }, "Could not sign out. Try again.");
  if (!account) return <section className="panel acct-out"><div><h2 className="h2">Sync decks and friends</h2></div><button className="btn" onClick={onSignIn}><LogIn size={17} />Sign in</button></section>;
  return <section className="panel stack">
    <div className="row spread"><div className="acct-who"><span className="eyebrow">Signed in</span><strong className="truncate">{account.displayName}</strong>{account.passwordEnabled && account.username !== account.displayName.toLowerCase() && <span className="small dim truncate">Sign-in name {account.username}</span>}</div><button className="btn sm" disabled={pending} onClick={() => void signOut()}><LogOut size={15} />Sign out</button></div>
    {me && account.tag !== me.tag && <div className="acct-tag"><span className="truncate">{me.name} <span className="faint">{me.tag}</span></span><button className="btn gold sm" disabled={pending} onClick={() => void act(async () => { await saveTag(me.tag); toast("Saved to your account"); }, "Could not save the player.")}>Save to account</button></div>}
    {google && !account.providers.includes("google") && <GoogleSignIn clientId={google} linkToken={token} onSession={linked} onError={setError} />}
    {account.passwordEnabled && (password === null ? <button className="acct-link" onClick={() => setPassword("")}><KeyRound size={15} />New recovery code</button>
      : <form className="row" onSubmit={(event) => { event.preventDefault(); if (token) void act(async () => { const { recoveryCode } = await rotateAccountRecovery(token, password); setPassword(null); setRecovery(recoveryCode); }, "Could not make a new code."); }}><label className="acct-field" style={{ flex: 1 }}><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password" aria-label="Password" autoComplete="current-password" autoFocus required /></label><button className="btn" disabled={pending}>Get code</button></form>)}
    {error && <p className="small loss" role="alert">{error}</p>}
    <button className="acct-link" onClick={() => setDeleting(true)}><Trash2 size={15} />Delete account</button>
    {deleting && <DeleteSheet account={account} onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); forgetHere(); toast("Account deleted"); }} />}
    {recovery && <RecoverySheet code={recovery} onDone={() => setRecovery("")} />}
  </section>;
}
