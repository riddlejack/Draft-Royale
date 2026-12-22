import { planSpin, type SpinPlan } from "./roulette";

/** The moving parts of one reel. Only transform and opacity ever change, so a busy phone cannot make the reels stutter. */
export interface ReelParts { root: HTMLElement; /** The sharp strip: the new cards on top, the old ones at the bottom. */ track: HTMLElement; /** Covers the strip while the reel is at full speed. */ blur: HTMLElement; /** The smeared strip inside it, which repeats. */ loop: HTMLCanvasElement; /** How many cards are on the sharp strip. */ cells: number }
export interface SpinEvents { /** A reel hits its stop. */ stop: (index: number, last: boolean) => void; /** The last reels run on. */ wait: (length: number) => void; /** A slow reel passes a card. */ pass: (index: number) => void; done: () => void }

export const STRIP = 6; const CELL_MS = 52; const RUN_IN = 2.6; const CREEP_MS = 980; const CREEP_CELLS = 4.4;
/** When the creeping reel's cards cross the line, as parts of CREEP_MS. */
const PASSES = [0.05, 0.13, 0.25, 0.45];

/** Runs one spin. The result is already on the strips: this only decides how they get there. */
export function runSpin(reels: readonly (ReelParts | null)[], prizes: readonly boolean[], ready: Promise<unknown>, events: SpinEvents) {
  const born = performance.now(); const timers = new Set<ReturnType<typeof setTimeout>>(); const running = new Map<number, Animation[]>(); const landed = new Set<number>();
  const later = (work: () => void, wait: number) => { const timer = setTimeout(() => { timers.delete(timer); work(); }, Math.max(0, wait)); timers.add(timer); };
  const moving = reels.map(Boolean); const total = moving.filter(Boolean).length; const plan: SpinPlan = planSpin(moving, prizes); let over = false; let stopping = false;
  const y = (reel: ReelParts, cells: number) => `translate3d(0,${cells * 100 / reel.cells}%,0)`;

  reels.forEach((reel, index) => {
    if (!reel) return; const old = -(reel.cells - 3);
    // A small kick back, then away.
    running.set(index, [
      reel.track.animate([{ transform: y(reel, old), easing: "cubic-bezier(.2,.7,.4,1)" }, { transform: y(reel, old - 0.2), offset: 0.36, easing: "cubic-bezier(.6,0,.9,.6)" }, { transform: y(reel, old + 2.2) }], { duration: 400, fill: "both" }),
      reel.blur.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 130, delay: 230, fill: "both" }),
      reel.loop.animate([{ transform: `translate3d(0,${-STRIP * 100 / (STRIP + 2)}%,0)` }, { transform: "translate3d(0,0,0)" }], { duration: STRIP * CELL_MS, iterations: Infinity }),
    ]);
  });

  /** Brings a reel in, so that it hits its stop `wait` from now. */
  const bring = (index: number, wait: number, creep: boolean) => {
    const reel = reels[index]!; const length = creep ? CREEP_MS : RUN_IN * CELL_MS;
    later(() => {
      const before = running.get(index) ?? []; const [away, cover] = before; away?.cancel();
      const roll = creep
        ? reel.track.animate([{ transform: y(reel, -CREEP_CELLS), easing: "cubic-bezier(.12,.5,.3,1)" }, { transform: y(reel, 0.3), offset: 0.76, easing: "cubic-bezier(.6,0,1,.7)" }, { transform: y(reel, 0), offset: 0.88, easing: "ease-out" }, { transform: y(reel, -0.05), offset: 0.93, easing: "ease-in-out" }, { transform: y(reel, 0) }], { duration: CREEP_MS / 0.88, fill: "backwards" })
        : reel.track.animate([{ transform: y(reel, -RUN_IN) }, { transform: y(reel, 0), offset: 0.36, easing: "cubic-bezier(.1,.6,.4,1)" }, { transform: y(reel, 0.2), offset: 0.54, easing: "cubic-bezier(.5,0,.5,1)" }, { transform: y(reel, -0.06), offset: 0.8, easing: "ease-in-out" }, { transform: y(reel, 0) }], { duration: length / 0.36, fill: "backwards" });
      const clear = reel.blur.animate([{ opacity: 1 }, { opacity: 0 }], { duration: creep ? 160 : 90, fill: "forwards" }); cover?.cancel();
      running.set(index, [roll, clear, ...before.slice(2)]);
      if (creep) PASSES.forEach((part) => later(() => events.pass(index), part * CREEP_MS));
    }, wait - length);
    later(() => {
      landed.add(index); const last = landed.size === total; events.stop(index, last);
      later(() => { const parts = running.get(index) ?? []; running.delete(index); parts.slice(1).forEach((part) => part.cancel()); if (last && !over) { over = true; events.done(); } }, last ? 260 : 320);
    }, wait);
  };

  // Art still on its way would leave holes, so the reels turn until it is here.
  void ready.then(() => {
    if (over || stopping) return; const late = Math.max(0, performance.now() - born + 260 - Math.min(...plan.stops.filter((stop): stop is number => stop !== null)));
    const passed = performance.now() - born - late; let warned = false;
    plan.stops.forEach((stop, index) => {
      if (stop === null) return; bring(index, stop - passed, plan.teased[index]!);
      const before = plan.stops.slice(0, index).filter((entry): entry is number => entry !== null).at(-1) ?? 300;
      if (stop - before > 700 && !warned) { warned = true; later(() => events.wait(Math.max(...plan.stops.map((entry) => entry ?? 0)) - before), before - passed + 60); }
    });
  });

  const clear = () => { timers.forEach(clearTimeout); timers.clear(); };
  return {
    /** Everything still turning stops now. */
    skip() {
      if (over || stopping || performance.now() - born < 420) return; stopping = true; clear(); let place = 0;
      void ready.then(() => {
        if (over) return;
        reels.forEach((reel, index) => {
          if (!reel) return;
          if (landed.has(index)) { const parts = running.get(index); running.delete(index); later(() => parts?.slice(1).forEach((part) => part.cancel()), 200); return; }
          bring(index, 150 + place++ * 26, false);
        });
      });
    },
    cancel() { over = true; clear(); running.forEach((parts) => parts.forEach((part) => part.cancel())); running.clear(); },
  };
}

/** Smears a strip of cards along the way it moves, once, so the browser only has to slide the result. */
export function drawBlur(canvas: HTMLCanvasElement, art: readonly HTMLImageElement[], width: number, height: number, paper: string) {
  const scale = Math.min(1.5, devicePixelRatio || 1); const w = Math.round(width * scale); const h = Math.round(height * scale); const full = h * STRIP;
  const strip = document.createElement("canvas"); strip.width = w; strip.height = full; const pen = strip.getContext("2d"); const out = canvas.getContext("2d");
  if (!pen || !out || !w) return;
  pen.fillStyle = paper; pen.fillRect(0, 0, w, full);
  for (let index = 0; index < STRIP; index += 1) { const image = art[index % art.length]; if (image?.naturalWidth) { const tall = h * 1.24; const wide = tall * image.naturalWidth / image.naturalHeight; pen.drawImage(image, (w - wide) / 2, index * h + (h - tall) / 2 - h * 0.03, wide, tall); } }
  // Each pass lays the strip over itself, twice as far along, so a few passes make one long even smear.
  pen.globalAlpha = 0.5; for (let shift = 1; shift < h * 0.45; shift *= 2) { const copy = document.createElement("canvas"); copy.width = w; copy.height = full; copy.getContext("2d")!.drawImage(strip, 0, 0); pen.drawImage(copy, 0, shift); pen.drawImage(copy, 0, shift - full, w, full); }
  canvas.width = w; canvas.height = h * (STRIP + 2); out.drawImage(strip, 0, 0); out.drawImage(strip, 0, full);
}
