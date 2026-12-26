import { useCallback, useSyncExternalStore } from "react";

/** One small file of recordings (NOTICE lists them), cut up and layered here. It loads shortly after a page that uses sound opens. Browsers keep it for a month, so a new file needs a new number. */
const FILE = "/assets/sounds/sounds.mp3?v=1";
/** Where each recording sits in the file, in seconds. Printed by scripts/build-sounds.mjs. */
const PARTS = {
  slide: [0.22, 0.1937], lift: [0.4637, 0.1979], set: [0.7115, 0.1122], snap: [0.8737, 0.1868], fan: [1.1105, 0.564], chip: [1.7245, 0.14], chips: [1.9145, 0.8], coins: [2.7645, 0.5994],
  tock: [3.4139, 0.0997], block: [3.5637, 0.1499], knock: [3.7636, 0.1291], thud: [3.9427, 0.3], slam: [4.2927, 0.2982], latch: [4.6409, 0.1], lever: [4.7909, 0.3], spring: [5.1409, 0.3036],
  blade: [5.4944, 0.32], pluck: [5.8644, 0.5], steel: [6.4144, 0.75], gong: [7.2144, 0.6467], bell: [7.9112, 0.8], reels: [8.8112, 0.72],
} as const satisfies Record<string, readonly [number, number]>;

/** recording, when it starts, how loud, and how many semitones up. `pluck` and `steel` are both a D, so the tunes below all sit in D major. */
type Layer = readonly [part: keyof typeof PARTS, at: number, volume: number, up?: number];
const tune = (part: "pluck" | "steel", from: number, step: number, volume: number, notes: readonly number[]): Layer[] => notes.map((note, index) => [part, from + index * step, volume, note]);

const SOUNDS = {
  // Draft
  deal: [["slide", 0, 0.42]],
  lift: [["lift", 0, 0.5, 4]],
  drop: [["set", 0, 0.5]],
  pick: [["snap", 0, 0.8], ["chip", 0.01, 0.4], ["steel", 0.02, 0.2, 12]],
  "rival-pick": [["set", 0, 0.6, -3], ["knock", 0.01, 0.45], ["pluck", 0.02, 0.16, -5]],
  "your-turn": [["pluck", 0, 0.42, 7], ["pluck", 0.11, 0.5, 12], ["bell", 0.11, 0.05]],
  tick: [["tock", 0, 0.42]],
  "last-tick": [["block", 0, 0.62, 3], ["knock", 0, 0.5]],
  ban: [["slam", 0, 0.85, -2], ["knock", 0.01, 0.55, -5], ["block", 0.01, 0.5, -9], ["latch", 0.14, 0.4]],
  steal: [["blade", 0, 0.55], ["snap", 0.2, 0.6], ["coins", 0.24, 0.28, 2]],
  sabotage: [["latch", 0, 0.4], ["pluck", 0.06, 0.45, 6], ["pluck", 0.2, 0.45, 3], ["pluck", 0.34, 0.55, 0], ["thud", 0.34, 0.4, -3]],
  round: [["fan", 0, 0.55], ["gong", 0.05, 0.4, -0.5], ["pluck", 0.05, 0.25, 12]],
  finish: [...tune("steel", 0, 0.1, 0.38, [0, 4, 7]), ["steel", 0.3, 0.5, 12], ["pluck", 0.3, 0.35, 0], ["snap", 0.3, 0.4]],
  win: [...tune("steel", 0, 0.09, 0.4, [0, 4, 7, 12]), ["steel", 0.44, 0.45, 9], ["steel", 0.58, 0.55, 12], ["steel", 0.58, 0.35, 16], ["pluck", 0.58, 0.4, 0], ["coins", 0.6, 0.35], ["bell", 0.58, 0.08]],
  error: [["block", 0, 0.5, -3], ["knock", 0, 0.45], ["block", 0.11, 0.5, -8], ["knock", 0.11, 0.45, -4]],
  // Friends
  invite: [["pluck", 0, 0.42, 7], ["pluck", 0.1, 0.46, 12], ["steel", 0.2, 0.4, 16], ["bell", 0.2, 0.06], ["pluck", 0.55, 0.36, 7], ["pluck", 0.65, 0.4, 12], ["steel", 0.75, 0.42, 16]],
  // Roulette
  lever: [["lever", 0, 0.55, -2], ["latch", 0.02, 0.4]],
  "lever-up": [["spring", 0, 0.3], ["thud", 0, 0.5, 4]],
  reels: [["reels", 0, 0.42]],
  stop: [["thud", 0, 0.8], ["latch", 0, 0.65, -4], ["block", 0, 0.5, -7], ["knock", 0, 0.5, -3]],
  shine: [["steel", 0, 0.45, 12], ["steel", 0.07, 0.35, 19], ["bell", 0.02, 0.09]],
  rise: [...Array.from({ length: 14 }, (_, index): Layer => ["pluck", index * 0.08, 0.14 + index * 0.02, index])],
  lock: [["latch", 0, 0.6], ["tock", 0.03, 0.4, 5]],
  unlock: [["latch", 0, 0.45, 5]],
  "pay-small": [...tune("steel", 0, 0.08, 0.36, [7, 12]), ["chips", 0.1, 0.28]],
  "pay-good": [...tune("steel", 0, 0.08, 0.4, [0, 4, 7, 12]), ["pluck", 0.24, 0.35], ["coins", 0.2, 0.4], ["chips", 0.5, 0.25]],
  "pay-big": [...tune("steel", 0, 0.08, 0.4, [0, 4, 7, 12, 7, 12, 16]), ["steel", 0.6, 0.5, 19], ["steel", 0.6, 0.45, 12], ["pluck", 0.6, 0.5], ["gong", 0.6, 0.3, -0.5], ["bell", 0.6, 0.1], ["coins", 0.3, 0.35], ["coins", 0.7, 0.45, 1], ["coins", 1.1, 0.35, -1], ["chips", 1.4, 0.3]],
} as const satisfies Record<string, readonly Layer[]>;
export type SoundName = keyof typeof SOUNDS;
export interface SoundOptions { volume?: number; /** 1 is as recorded, 2 an octave up and twice as fast. */ rate?: number; /** -1 left to 1 right. */ pan?: number; /** Repeats until the function `play` returns is called. */ loop?: boolean; /** Also in a tab behind others. */ behind?: boolean }

const KEY = "draft-royale:sound-on"; const quiet = () => undefined;
/** A voice's level, and how many of the same sound may ring at once before the oldest fades. */
const SAME = 3; const VOICES = 10; const APART = 0.03;
let context: AudioContext | null = null; let out: AudioNode | null = null; let sheet: AudioBuffer | null = null; let loading = false; let shift = 0;
interface Voice { name: SoundName; from: number; ends: number; gain: GainNode; nodes: AudioBufferSourceNode[] }
let voices: Voice[] = [];

let on = read();
/** On unless switched off here. The old "sound" setting started off for everyone, so only a yes from it means anything, and yes is already the default. */
function read() { try { return localStorage.getItem(KEY) !== "false"; } catch { return true; } }
const watchers = new Set<() => void>();
const watch = (watcher: () => void) => { watchers.add(watcher); setTimeout(warm, 500); return () => { watchers.delete(watcher); }; };
export const soundOn = () => on;
function toggle() {
  on = !on; try { localStorage.setItem(KEY, String(on)); } catch { /* Lasts until the page closes. */ }
  if (on) { warm(); unlockSound(); } else hush();
  watchers.forEach((watcher) => watcher());
}
/** The one sound setting, for a switch. A page that shows it also gets the sounds ready. */
export function useSound(): [on: boolean, toggle: () => void] { return [useSyncExternalStore(watch, soundOn, () => true), useCallback(toggle, [])]; }

/** Fetches and decodes the file once. Decoding needs no tap, so the very first tap can already be heard. */
function warm() {
  if (!on || sheet || loading || typeof OfflineAudioContext === "undefined") return;
  loading = true;
  void fetch(FILE, { priority: "low" }).then((response) => { if (!response.ok) throw new Error(String(response.status)); return response.arrayBuffer(); }).then((data) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(data)).then((buffer) => {
    // Each browser puts its own silence in front of an MP3. The click at 0.1 s shows how much.
    const data = buffer.getChannelData(0); const end = buffer.sampleRate * 0.2; let at = 0; while (at < end && Math.abs(data[at]!) < 0.3) at += 1;
    shift = at < end ? at / buffer.sampleRate - 0.1 : 0; sheet = buffer; open();
  }).catch(quiet).finally(() => { loading = false; });
}

/** Opens the speaker, still silent. This can take a third of a second, so it happens while the page is idle and not under the first tap. */
function open() {
  if (context || typeof AudioContext === "undefined") return;
  // "ambient" keeps the visitor's own music going and obeys the iPhone ringer switch.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession; if (session) session.type = "ambient";
  context = new AudioContext({ latencyHint: "interactive" });
  const limit = context.createDynamicsCompressor(); limit.threshold.value = -9; limit.knee.value = 6; limit.ratio.value = 10; limit.attack.value = 0.002; limit.release.value = 0.12;
  const master = context.createGain(); master.gain.value = 0.85; master.connect(limit).connect(context.destination); out = master;
}

/** Browsers only allow sound after a tap. Safe to call at any time; it does its work inside a real one. */
export function unlockSound() {
  if (!on || typeof AudioContext === "undefined" || document.hidden) return;
  try {
    open(); if (!context) return;
    // iPhones also report "interrupted" after a call, and only come back in a tap.
    if (context.state !== "running") { void context.resume().catch(quiet); const blip = context.createBufferSource(); blip.buffer = context.createBuffer(1, 1, 22050); blip.connect(context.destination); blip.start(); }
    warm();
  } catch { /* Sound is optional. */ }
}

function fade(voice: Voice, seconds = 0.04) {
  if (!context) return; const now = context.currentTime;
  try { voice.gain.gain.cancelScheduledValues(now); voice.gain.gain.setTargetAtTime(0, now, seconds / 3); voice.nodes.forEach((node) => node.stop(now + seconds * 2)); } catch { /* Already over. */ }
  voices = voices.filter((entry) => entry !== voice);
}
function hush() { [...voices].forEach((voice) => fade(voice, 0.01)); voices = []; void context?.suspend().catch(quiet); }

/** Plays a sound if it can right now, and says nothing if it cannot. Returns a way to stop it early. */
export function play(name: SoundName, { volume = 1, rate = 1, pan = 0, loop = false, behind = false }: SoundOptions = {}): () => void {
  if (!on || !context || !out || !sheet || document.hidden && !behind || context.state === "suspended" && !navigator.userActivation?.isActive) return quiet;
  try {
    const now = context.currentTime; voices = voices.filter((voice) => voice.ends > now);
    const same = voices.filter((voice) => voice.name === name);
    if (same.some((voice) => now - voice.from < APART)) return quiet;
    if (same.length >= SAME) fade(same[0]!); else if (voices.length >= VOICES) fade(voices.find((voice) => voice.ends < Infinity) ?? voices[0]!);
    const gain = context.createGain(); gain.gain.value = volume; let end: AudioNode = gain;
    if (pan && context.createStereoPanner) { const side = context.createStereoPanner(); side.pan.value = Math.max(-1, Math.min(1, pan)); end = gain.connect(side); }
    end.connect(out);
    const voice: Voice = { name, from: now, ends: loop ? Infinity : now, gain, nodes: [] };
    // Cards never land twice in quite the same way.
    const wobble = name === "deal" || name === "drop" || name === "lift" ? 0.94 + Math.random() * 0.12 : 1;
    for (const [part, at, level, up = 0] of SOUNDS[name] as readonly Layer[]) {
      const [from, length] = PARTS[part]; const speed = rate * wobble * 2 ** (up / 12); const start = now + at / rate;
      const node = context.createBufferSource(); node.buffer = sheet; node.playbackRate.value = speed;
      const own = context.createGain(); own.gain.value = level; node.connect(own).connect(gain);
      if (loop) { node.loop = true; node.loopStart = from + shift; node.loopEnd = from + shift + length; node.start(start, from + shift); }
      else { node.start(start, Math.max(0, from + shift), length); voice.ends = Math.max(voice.ends, start + length / speed); }
      voice.nodes.push(node);
    }
    voices.push(voice);
    if (!loop) voice.nodes.at(-1)!.onended = () => setTimeout(() => end.disconnect(), 1500);
    return () => fade(voice, loop ? 0.08 : 0.04);
  } catch { return quiet; }
}

/** An invite, which is worth hearing from a tab behind others too. */
export function ring() {
  if (!document.hidden) { play("invite"); return; }
  if (!on || !context) return;
  void context.resume().then(() => { play("invite", { behind: true }); setTimeout(() => { if (document.hidden) void context?.suspend().catch(quiet); }, 2500); }).catch(quiet);
}

if (typeof document !== "undefined") {
  const tap = () => { if ((context ? context.state !== "running" : watchers.size) && navigator.userActivation?.isActive !== false) unlockSound(); };
  for (const event of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) document.addEventListener(event, tap, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) hush(); else if (on && context) void context.resume().catch(quiet); });
}
