// Packs the recordings behind apps/web/src/lib/sound.ts into one small MP3 and prints the table of where each one sits.
// usage: node scripts/build-sounds.mjs <folder holding the CC0 packs named in NOTICE> [output.mp3]
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const [folder, out = "public/assets/sounds/sounds.mp3"] = process.argv.slice(2);
const RATE = 44100; const GAP = 0.05;
const files = new Map(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".ogg")).map((entry) => [entry.name.slice(0, -4), path.join(entry.parentPath, entry.name)]));
/** [name, recording, longest it may run, where to start looking, cut below this pitch] */
const PARTS = [
  ["slide", "card-slide-4", 0.2], ["lift", "card-slide-6", 0.2], ["set", "card-place-1", 0.14], ["snap", "card-place-3", 0.24], ["fan", "card-fan-1", 0.68],
  ["chip", "chip-lay-3", 0.14], ["chips", "chips-handle-5", 0.8], ["coins", "handleCoins", 0.68],
  ["tock", "wood_hit_05", 0.1], ["block", "wood_hit_07", 0.15], ["knock", "wood_hit_09", 0.13], ["thud", "slam_02", 0.3], ["slam", "metal_slam_01", 0.3],
  ["latch", "metalLatch", 0.1], ["lever", "metal_open_01", 0.3], ["spring", "metal_spring_01", 0.32], ["blade", "knifeSlice", 0.32],
  ["pluck", "jingles_PIZZA07", 0.5, 0.685], ["steel", "jingles_STEEL07", 0.75, 0.685], ["gong", "gong_02", 0.65], ["bell", "bell_01", 0.8],
];

const decode = (name) => { const raw = execFileSync("ffmpeg", ["-v", "error", "-i", files.get(name) ?? name, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 }); return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)); };
const peak = (data) => data.reduce((top, value) => Math.max(top, Math.abs(value)), 0);
/** Starts on the first audible sample, so nothing plays late, and ends in a short fade. */
function trim(data, longest, from = 0) {
  const top = peak(data.subarray(Math.round(from * RATE))); let start = Math.round(from * RATE);
  while (Math.abs(data[start]) < top * 0.12) start += 1;
  start = Math.max(0, start - 60); let end = Math.min(data.length, start + Math.round(longest * RATE));
  while (end > start && Math.abs(data[end - 1]) < top * 0.006) end -= 1;
  const cut = data.slice(start, end); const fade = Math.min(cut.length >> 1, Math.round(0.05 * RATE));
  for (let at = 0; at < cut.length; at += 1) cut[at] *= Math.min(1, at / 30) * Math.min(1, (cut.length - at) / fade);
  return level(cut);
}
/** Brings every recording to the same loudness, not the same peak: a click's one sharp spike would otherwise leave the rest of it too quiet. */
function level(data) {
  const size = Math.round(0.02 * RATE); let loudest = 0;
  for (let at = 0; at === 0 || at + size <= data.length; at += size >> 2) { let sum = 0; for (let index = at; index < Math.min(data.length, at + size); index += 1) sum += data[index] ** 2; loudest = Math.max(loudest, Math.sqrt(sum / size)); }
  return data.map((value) => 0.9 * Math.tanh(value * 0.3 / loudest / 0.9));
}
const parts = new Map(PARTS.map(([name, file, longest, from]) => [name, trim(decode(file), longest, from)]));

/** The reels turning: a ratchet of wooden stops under a rolling plucked chord. Wraps round, so it loops without a seam. */
function reels() {
  const step = 0.09; const steps = 8; const loop = new Float32Array(Math.round(step * steps * RATE));
  const lay = (data, at, volume, semitones) => { const speed = 2 ** (semitones / 12); for (let index = 0; index * speed < data.length - 1; index += 1) { const from = index * speed; const low = Math.floor(from); loop[(Math.round(at * RATE) + index) % loop.length] += volume * (data[low] + (data[low + 1] - data[low]) * (from - low)); } };
  [0, 4, 7, 12, 16, 12, 7, 4].forEach((note, index) => { lay(parts.get("pluck"), index * step, 0.3, note); lay(parts.get("tock"), index * step, index % 2 ? 0.34 : 0.5, -5); lay(parts.get("latch"), (index + 0.5) * step, 0.1, -3); });
  return level(loop);
}
const spin = reels(); const lead = Math.round(0.05 * RATE);
// The loop carries a little of itself on both sides, so MP3 smearing at its ends is never heard.
parts.set("reels", Float32Array.from({ length: spin.length + lead * 2 }, (_, at) => spin[(at - lead + spin.length) % spin.length]));

// A click at a known place: decoders add different amounts of silence in front, and this shows how much.
const sheet = []; let at = Math.round(0.1 * RATE); sheet.push([at, Float32Array.from({ length: 24 }, (_, index) => index < 12 ? 0.95 : -0.95)]); at += Math.round(0.12 * RATE);
const table = {};
for (const [name, data] of parts) { sheet.push([at, data]); const edge = name === "reels" ? lead : 0; table[name] = [+((at + edge) / RATE).toFixed(4), +((data.length - edge * 2) / RATE).toFixed(4)]; at += data.length + Math.round(GAP * RATE); }
const all = new Float32Array(at); for (const [from, data] of sheet) all.set(data, from);
mkdirSync(path.dirname(out), { recursive: true });
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "-", "-c:a", "libmp3lame", "-b:a", "72k", "-map_metadata", "-1", out], { input: Buffer.from(all.buffer) });
console.log(`${(all.length / RATE).toFixed(1)} s`); console.log(Object.entries(table).map(([name, [from, length]]) => `${name}: [${from}, ${length}]`).join(", "));
