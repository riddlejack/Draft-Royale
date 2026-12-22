import { BLACK, BOLD, DISPLAY, emojiPicture, escapeXml, layout, type FontFace } from "./text.js";

export const WIDTH = 1200;
export const HEIGHT = 630;
export const GOLD = "#ffc93c";
export const BLUE = "#4ea8ff";
export const RED = "#ff6b6b";
export const WIN = "#45d483";
export const DIM = "#b4c6db";
const INK = "#071120";
const n = (value: number) => String(Math.round(value * 100) / 100);

export interface TextOptions { x: number; y: number; size: number; min?: number; max: number; anchor?: "start" | "middle" | "end"; fill?: string; face?: FontFace; /** The game's lettering: dark outline with a solid drop. */ pop?: boolean; opacity?: number }
/** One line of text with y as its baseline. Returns the drawing and the space it took. */
export function text(value: string, options: TextOptions): { svg: string; width: number; size: number } {
  const face = options.face ?? DISPLAY; const { size, width, parts } = layout(value, { size: options.size, min: options.min, max: options.max, face });
  const left = options.x - (options.anchor === "middle" ? width / 2 : options.anchor === "end" ? width : 0);
  const pop = options.pop ?? face === DISPLAY; const outline = Math.max(4, size * 0.16); const drop = Math.max(2, size * 0.07);
  const line = (dy: number, fill: string, stroke: string) => {
    let x = left;
    return parts.map((part) => {
      const at = x; x += part.width * size;
      if (part.part === "emoji") {
        const data = dy ? null : emojiPicture(part.text.codePointAt(0)!);
        return data ? `<image x="${n(at + size * 0.06)}" y="${n(options.y - size * 0.88)}" width="${n(size * 1.06)}" height="${n(size * 1.06)}" href="${data}"/>` : "";
      }
      return `<text xml:space="preserve" x="${n(at)}" y="${n(options.y + dy)}" font-family="${part.part.family}" font-weight="${part.part.weight}" font-size="${n(size)}" fill="${fill}"${stroke}>${escapeXml(part.text)}</text>`;
    }).join("");
  };
  const stroke = ` stroke="${INK}" stroke-width="${n(outline)}" stroke-linejoin="round" paint-order="stroke"`;
  const drawn = pop ? line(drop, INK, stroke) + line(0, options.fill ?? "#fff", stroke) : line(0, options.fill ?? "#fff", "");
  return { svg: options.opacity === undefined ? drawn : `<g opacity="${options.opacity}">${drawn}</g>`, width, size };
}
/** Small print. */
export const label = (value: string, options: Omit<TextOptions, "face" | "pop"> & { heavy?: boolean }) => text(value, { fill: DIM, ...options, face: options.heavy === false ? BOLD : BLACK, pop: false });

/** Card pictures are 285 by 420 with a 14 pixel margin; x, y and width here describe the visible card. */
export const cardHeight = (width: number) => width * 372 / 257;
export interface CardArt { art: string; level?: number | null; dim?: boolean }
export function card(source: CardArt, x: number, y: number, width: number, options: { turn?: number; shadow?: boolean } = {}): string {
  const scale = width / 257; const height = cardHeight(width);
  const turn = options.turn ? ` transform="rotate(${n(options.turn)} ${n(x + width / 2)} ${n(y + height / 2)})"` : "";
  const shadow = options.shadow === false ? "" : `<rect x="${n(x + width * 0.05)}" y="${n(y + height * 0.3)}" width="${n(width * 0.9)}" height="${n(height * 0.72)}" rx="${n(width * 0.12)}" fill="#000" opacity=".36"/>`;
  const picture = `<image x="${n(x - 14 * scale)}" y="${n(y - 16 * scale)}" width="${n(285 * scale)}" height="${n(420 * scale)}" href="art:${source.art}"/>`;
  const size = Math.max(15, width * 0.21);
  const pill = source.level ? `<rect x="${n(x + width * 0.5 - size * 0.95)}" y="${n(y + height - size * 0.82)}" width="${n(size * 1.9)}" height="${n(size * 1.24)}" rx="${n(size * 0.3)}" fill="${INK}" opacity=".94"/>${label(String(source.level), { x: x + width / 2, y: y + height + size * 0.16, size, max: 90, anchor: "middle", fill: "#fff" }).svg}` : "";
  return `<g${turn}>${shadow}${picture}${pill}</g>`;
}
/** Rows of cards; the space between is the same both ways. */
export const cardGrid = (cards: readonly CardArt[], x: number, y: number, width: number, options: { columns?: number; gap?: number; rowGap?: number } = {}) => {
  const columns = options.columns ?? 4; const gap = options.gap ?? width * 0.08;
  return cards.map((item, i) => card(item, x + (i % columns) * (width + gap), y + Math.floor(i / columns) * (cardHeight(width) + (options.rowGap ?? gap)), width)).join("");
};

export const elixir = (value: string, x: number, y: number, size: number) => {
  const number = text(value, { x: x + size * 1.12, y: y + size * 0.37, size, max: 300 });
  return { svg: `<image x="${n(x)}" y="${n(y - size * 0.53)}" width="${n(size)}" height="${n(size * 1.06)}" href="art:ui/elixir.png"/>${number.svg}`, width: size * 1.12 + number.width };
};

/** Light rays spreading from a point. */
export function rays(x: number, y: number, color: string, opacity: number, count = 14): string {
  const wedges = Array.from({ length: count }, (_, i) => {
    const from = (i / count) * Math.PI * 2 + 0.13; const to = from + Math.PI / count;
    return `M${n(x)} ${n(y)}L${n(x + Math.cos(from) * 1500)} ${n(y + Math.sin(from) * 1500)}L${n(x + Math.cos(to) * 1500)} ${n(y + Math.sin(to) * 1500)}Z`;
  }).join("");
  return `<defs><radialGradient id="ray" gradientUnits="userSpaceOnUse" cx="${n(x)}" cy="${n(y)}" r="760"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient></defs><path d="${wedges}" fill="url(#ray)"/>`;
}
export const glow = (id: string, x: number, y: number, radius: number, color: string, opacity: number) =>
  `<defs><radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient></defs><circle cx="${n(x)}" cy="${n(y)}" r="${n(radius)}" fill="url(#${id})"/>`;

const base = `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b69b0"/><stop offset=".55" stop-color="#173f73"/><stop offset="1" stop-color="#0d2140"/></linearGradient><pattern id="tile" width="56" height="56" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="28" height="28" fill="#fff" opacity=".028"/><rect x="28" y="28" width="28" height="28" fill="#fff" opacity=".028"/></pattern></defs>`;
export const sky = `<rect width="1200" height="630" fill="url(#sky)"/>`;
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** The strip every image ends with: where it is from, what it counts and when. */
export function frame(body: string, foot: { note?: string; at?: number }): string {
  const right = [foot.note, day.format(foot.at ?? Date.now())].filter(Boolean).join("  ·  ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${base}${body}<rect y="578" width="1200" height="52" fill="#081425"/>`
    + `${text("draft-royale.com", { x: 40, y: 612, size: 23, max: 420, fill: GOLD, pop: false }).svg}${label(right, { x: 1160, y: 612, size: 21, max: 660, anchor: "end" }).svg}</svg>`;
}
export const tiles = `<rect width="1200" height="630" fill="url(#tile)"/>`;
