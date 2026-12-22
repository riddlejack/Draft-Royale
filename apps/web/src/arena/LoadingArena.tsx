import { useEffect, useMemo, useRef, useState } from "react";
import { filterArenaCards, type ArenaCard, type ArenaView } from "@draft-royale/shared";
import { X } from "lucide-react";
import { twistLine, twistOf } from "./components/rules";
import { rivalName } from "./components/useArenaRoom";

/** The dealt cards' images, kept so that their decoded pixels are still there when the board draws them. */
let ready: HTMLImageElement[] = [];
/** Later offers are secret, so the whole pool's small art comes in quietly behind the first one, a few cards at a time. */
function fetchRest(cards: readonly ArenaCard[], dealt: ReadonlySet<ArenaCard>) {
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const urls = cards.filter((card) => !dealt.has(card)).flatMap((card) => card.forms.find((form) => form.key === "base")?.asset ?? card.forms[0]?.asset ?? []);
  const next = () => { const url = urls.shift(); if (!url) return; const img = new Image(); img.fetchPriority = "low"; img.onload = img.onerror = next; img.src = url; ready.push(img); };
  for (let index = 0; index < 4; index += 1) next();
}

/** Loads the dealt cards' art, then reports ready once somebody is actually looking at this screen. */
export function LoadingArena({ room, cards, onClose, onLoaded }: { room: ArenaView; cards: ArenaCard[]; onClose: () => void; onLoaded: () => Promise<unknown> }) {
  const [progress, setProgress] = useState(0); const [failed, setFailed] = useState(false); const [attempt, setAttempt] = useState(0);
  const report = useRef(onLoaded); report.current = onLoaded;
  const keys = [...new Set([...room.board.map((cell) => cell.cardKey), ...room.participants.flatMap((player) => player.deck.map((entry) => entry.cardKey))])].sort().join(",");
  const dealt = useMemo(() => { const wanted = new Set(keys.split(",")); return cards.filter((card) => wanted.has(card.key)); }, [cards, keys]);
  const loaded = room.participants.find((player) => player.seat === room.viewer)?.loaded;
  const rival = room.participants.find((player) => player.seat !== room.viewer);
  useEffect(() => {
    if (!dealt.length || loaded) return;
    let live = true; let done = 0; ready = []; let next = 0; let stopWaiting = () => undefined as void;
    setFailed(false); setProgress(0);
    const urls = ["/assets/placeholder-card.svg", ...dealt.flatMap((card) => card.forms.filter((form) => room.settings.specialForms || form.key === "base").map((form) => form.asset))];
    const image = (url: string) => new Promise<void>((resolve, reject) => {
      const img = new Image(); const timer = setTimeout(() => reject(new Error("timeout")), 30_000);
      img.onload = () => { clearTimeout(timer); ready.push(img); void img.decode().catch(() => undefined).then(() => resolve()); }; img.onerror = () => { clearTimeout(timer); reject(new Error("unavailable")); }; img.src = url;
    });
    const worker = async () => { while (live && next < urls.length) { await image(urls[next++]!); done += 1; if (live) setProgress(done / urls.length); } };
    const visible = () => document.hidden ? new Promise<void>((resolve) => {
      const check = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", check); resolve(); } };
      document.addEventListener("visibilitychange", check); stopWaiting = () => document.removeEventListener("visibilitychange", check);
    }) : Promise.resolve();
    void Promise.all(Array.from({ length: 8 }, worker)).then(visible).then(async () => { if (!live) return; if (room.settings.mode !== "mega") fetchRest(filterArenaCards(cards, room.settings), new Set(dealt)); await report.current(); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; stopWaiting(); };
  }, [attempt, cards, dealt, loaded, room.settings]);
  return <main className="full loading-arena"><button className="btn sm icon loading-close" onClick={onClose} aria-label="Close"><X size={18} /></button><div className="loading-in">
    {failed ? <><h1 className="h2">Cards did not load</h1><button className="btn gold big" onClick={() => setAttempt((value) => value + 1)}>Try again</button></>
      : <><h1 className="h2">{loaded ? `Waiting for ${rivalName(rival)}` : "Dealing"}</h1>{twistOf(room.settings) !== "none" && <p className="join-line">{twistLine(room.settings)}</p>}<div className="meter"><i style={{ width: `${(loaded ? 1 : progress) * 100}%` }} /></div></>}
  </div></main>;
}
