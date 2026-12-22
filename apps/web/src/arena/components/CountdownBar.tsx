import { memo, useEffect, useRef, type ReactNode } from "react";
import { play } from "../../lib/sound";

/**
 * Stays in place for the whole draft, so the clock never appears and disappears between turns.
 * The bar is one animation the browser runs by itself and the number is written once a second, so nothing else is drawn again for it.
 */
export const CountdownBar = memo(function CountdownBar({ deadlineAt, totalMs, tone, ticking, now, children }: { deadlineAt: number | null; totalMs: number; tone: "you" | "rival"; /** Whether the last seconds can be heard. */ ticking: boolean; now: () => number; children?: ReactNode }) {
  const root = useRef<HTMLDivElement>(null); const bar = useRef<HTMLElement>(null); const text = useRef<HTMLElement>(null); const heard = useRef(ticking); heard.current = ticking;
  useEffect(() => {
    if (deadlineAt === null) { text.current!.textContent = ""; root.current!.classList.remove("is-low"); return; }
    const left = deadlineAt - now(); const from = Math.max(0, Math.min(left, totalMs)); let timer: ReturnType<typeof setTimeout>;
    const run = bar.current!.animate([{ transform: `scaleX(${from / Math.max(1, totalMs)})` }, { transform: "scaleX(0)" }], { duration: from, delay: Math.max(0, left - totalMs), fill: "both" });
    const step = () => {
      const rest = Math.max(0, deadlineAt - now()); const seconds = Math.min(Math.ceil(rest / 1000), Math.ceil(totalMs / 1000));
      text.current!.textContent = String(seconds); root.current!.setAttribute("aria-label", `${seconds} seconds left`); root.current!.classList.toggle("is-low", seconds <= 5);
      if (heard.current && seconds > 0 && seconds <= 5) play(seconds === 1 ? "last-tick" : "tick");
      if (rest > 0) timer = setTimeout(step, Math.max(20, rest - (seconds - 1) * 1000 + 8));
    };
    step();
    return () => { clearTimeout(timer); run.cancel(); };
  }, [deadlineAt, totalMs, now]);
  return <div className="clock-row"><div ref={root} className={`draft-timer is-${tone}`} role="timer" aria-label="Clock"><span className="draft-timer-track"><i ref={bar} /></span><b ref={text} /></div>{children}</div>;
});
