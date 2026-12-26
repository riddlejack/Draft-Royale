import { useState, type ReactNode } from "react";
import { isOldEnough, keepAge, readAge, type Age } from "./age";
import { Sheet } from "./ui";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Opens beside the page, so a half-filled form is still there afterwards. */
export const PrivacyLink = () => <a className="small faint" href="/privacy" target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>Privacy</a>;

/** Asks for the month and year of birth, without saying what the answer decides. */
export function AgeQuestion({ onAnswer }: { onAnswer: (ok: boolean) => void }) {
  const [month, setMonth] = useState(""); const [year, setYear] = useState(""); const now = new Date().getFullYear();
  return <form className="stack" onSubmit={(event) => { event.preventDefault(); onAnswer(isOldEnough(Number(year), Number(month))); }}>
    <p className="dim">We use this once to set up the right features and don’t save it.</p>
    <div className="row">
      <select className="text-field" aria-label="Month" value={month} onChange={(event) => setMonth(event.target.value)} required><option value="">Month</option>{MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}</select>
      <select className="text-field" aria-label="Year" value={year} onChange={(event) => setYear(event.target.value)} required><option value="">Year</option>{Array.from({ length: 110 }, (_, index) => <option key={index} value={now - index}>{now - index}</option>)}</select>
    </div>
    <button className="btn gold big">Continue</button>
    <PrivacyLink />
  </form>;
}

/** Stands in front of accounts and friends until the visitor has answered. `open` lets them past regardless. */
export function AgeGate({ open = false, onClose, children }: { open?: boolean; onClose: () => void; children: ReactNode }) {
  const [age, setAge] = useState<Age>(readAge);
  if (open || age === "ok") return children;
  if (age === "young") return <Sheet title="You can keep drafting" onClose={onClose}><p className="dim">You can also look up players and decks. Accounts and friends aren’t available for you on this site.</p><button className="btn gold big" onClick={onClose}>OK</button></Sheet>;
  return <Sheet title="When were you born?" onClose={onClose}><AgeQuestion onAnswer={(ok) => { keepAge(ok); setAge(ok ? "ok" : "young"); }} /></Sheet>;
}

/** The same question for a profile made before it was asked. It has to be answered, and nothing is erased on a slip of the finger. */
export function LateAgeQuestion({ account, onOld, onYoung }: { account: boolean; onOld: () => Promise<void>; onYoung: () => Promise<void> }) {
  const [young, setYoung] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const run = async (work: () => Promise<void>) => { setPending(true); setError(""); try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : "That did not work. Try again."); } finally { setPending(false); } };
  return <Sheet title={young ? "Accounts and friends are for people 13 and older" : "When were you born?"} onClose={() => undefined}>
    {young ? <><p className="dim">{account ? "Your account, friends and synced decks" : "Your name and friend list"} will be erased. You can still draft and look up players, and decks saved in this browser stay.</p>
      <div className="row"><button className="btn" style={{ flex: 1 }} disabled={pending} onClick={() => setYoung(false)}>Check the date</button><button className="btn loss" style={{ flex: 1 }} disabled={pending} onClick={() => void run(onYoung)}>{pending ? "Erasing" : "Erase"}</button></div></>
      : <AgeQuestion onAnswer={(ok) => { if (ok) void run(onOld); else setYoung(true); }} />}
    {error && <p className="small loss" role="alert">{error}</p>}
  </Sheet>;
}
