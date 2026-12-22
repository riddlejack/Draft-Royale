import { closeSync, existsSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { plainName } from "@draft-royale/ledger";
import { repoRoot } from "../config.js";

/** Text for the share images: player names hold any script, so every character is given a font that has it. */
export interface FontFace { file: string; family: string; weight: number; /** Advance width in ems, or null when the font lacks the character. */ width: (code: number) => number | null }

const OWN = path.join(repoRoot, "apps/server/src/share/fonts");
const SYSTEM = "/System/Library/Fonts";

class FontReader {
  private readonly handle: number;
  constructor(readonly file: string) { this.handle = openSync(file, "r"); }
  read(at: number, length: number): Buffer { const buffer = Buffer.alloc(length); readSync(this.handle, buffer, 0, length, at); return buffer; }
  /** Tables of one face; collections hold several. */
  tables(face = 0): Map<string, { at: number; length: number }> {
    const start = this.read(0, 12).toString("latin1", 0, 4) === "ttcf" ? this.read(12 + face * 4, 4).readUInt32BE(0) : 0;
    const count = this.read(start + 4, 2).readUInt16BE(0); const list = this.read(start + 12, count * 16);
    return new Map(Array.from({ length: count }, (_, i) => [list.toString("latin1", i * 16, i * 16 + 4), { at: list.readUInt32BE(i * 16 + 8), length: list.readUInt32BE(i * 16 + 12) }]));
  }
  close() { closeSync(this.handle); }
}

function glyphLookup(cmap: Buffer): (code: number) => number {
  const count = cmap.readUInt16BE(2); let four = 0; let twelve = 0;
  for (let i = 0; i < count; i += 1) {
    const platform = cmap.readUInt16BE(4 + i * 8); const at = cmap.readUInt32BE(8 + i * 8); const format = cmap.readUInt16BE(at);
    if (format === 12) twelve = at; else if (format === 4 && (platform === 0 || platform === 3)) four = at;
  }
  return (code) => {
    if (twelve) {
      let low = 0; let high = cmap.readUInt32BE(twelve + 12) - 1;
      while (low <= high) {
        const middle = (low + high) >> 1; const at = twelve + 16 + middle * 12;
        if (code < cmap.readUInt32BE(at)) high = middle - 1; else if (code > cmap.readUInt32BE(at + 4)) low = middle + 1;
        else return cmap.readUInt32BE(at + 8) + code - cmap.readUInt32BE(at);
      }
    }
    if (!four || code > 0xffff) return 0;
    const segments = cmap.readUInt16BE(four + 6) / 2; const ends = four + 14;
    for (let i = 0; i < segments; i += 1) {
      if (code > cmap.readUInt16BE(ends + i * 2)) continue;
      const start = cmap.readUInt16BE(ends + 2 + (segments + i) * 2);
      if (code < start) return 0;
      const delta = cmap.readUInt16BE(ends + 2 + (segments * 2 + i) * 2); const at = ends + 2 + (segments * 3 + i) * 2; const offset = cmap.readUInt16BE(at);
      if (!offset) return (code + delta) & 0xffff;
      const glyph = cmap.readUInt16BE(at + offset + (code - start) * 2);
      return glyph ? (glyph + delta) & 0xffff : 0;
    }
    return 0;
  };
}

function loadFace(file: string, family: string, weight: number): FontFace | null {
  if (!existsSync(file)) return null;
  try {
    const reader = new FontReader(file); const tables = reader.tables(); const table = (name: string) => { const { at, length } = tables.get(name)!; return reader.read(at, length); };
    const units = table("head").readUInt16BE(18); const metrics = table("hhea").readUInt16BE(34); const advances = table("hmtx"); const glyph = glyphLookup(table("cmap"));
    reader.close();
    return { file, family, weight, width: (code) => { const found = glyph(code); return found ? advances.readUInt16BE(Math.min(found, metrics - 1) * 4) / units : null; } };
  } catch { return null; }
}

/** Colour emoji come from the system font as pictures, because the renderer only draws outlines. */
class Emoji {
  private source: { reader: FontReader; glyph: (code: number) => number; sbix: number; strike: number } | null | undefined;
  private readonly found = new Map<number, string | null>();
  picture(code: number): string | null {
    const known = this.found.get(code);
    if (known !== undefined) return known;
    let picture: string | null = null;
    try { picture = this.extract(code); } catch { picture = null; }
    if (this.found.size > 300) this.found.clear();
    this.found.set(code, picture);
    return picture;
  }
  private extract(code: number): string | null {
    if (this.source === undefined) {
      const file = path.join(SYSTEM, "Apple Color Emoji.ttc");
      if (!existsSync(file)) this.source = null;
      else {
        const reader = new FontReader(file); const tables = reader.tables(); const cmap = tables.get("cmap")!; const sbix = tables.get("sbix")!.at;
        const strikes = Array.from({ length: reader.read(sbix + 4, 4).readUInt32BE(0) }, (_, i) => sbix + reader.read(sbix + 8 + i * 4, 4).readUInt32BE(0));
        const strike = strikes.find((at) => reader.read(at, 2).readUInt16BE(0) >= 90) ?? strikes.at(-1)!;
        this.source = { reader, glyph: glyphLookup(reader.read(cmap.at, cmap.length)), sbix, strike };
      }
    }
    const source = this.source; const glyph = source?.glyph(code);
    if (!source || !glyph) return null;
    const range = source.reader.read(source.strike + 4 + glyph * 4, 8); const from = range.readUInt32BE(0); const to = range.readUInt32BE(4);
    if (to - from <= 8 || to - from > 200_000) return null;
    const data = source.reader.read(source.strike + from, to - from);
    return data.toString("latin1", 4, 8) === "png " ? `data:image/png;base64,${data.subarray(8).toString("base64")}` : null;
  }
}

const isFace = (face: FontFace | null): face is FontFace => face !== null;
export const BLACK = loadFace(path.join(OWN, "nunito-sans-900.ttf"), "Nunito Sans", 900)!;
/** The game's lettering. The public source comes without it and uses the heaviest plain face instead. */
export const DISPLAY = loadFace(path.join(OWN, "supercell-magic.ttf"), "Supercell-Magic", 400) ?? BLACK;
export const BOLD = loadFace(path.join(OWN, "nunito-sans-700.ttf"), "Nunito Sans", 700)!;
const others = [
  loadFace(path.join(SYSTEM, "Hiragino Sans GB.ttc"), "Hiragino Sans GB", 600), loadFace(path.join(SYSTEM, "AppleSDGothicNeo.ttc"), "Apple SD Gothic Neo", 800),
  loadFace(path.join(SYSTEM, "GeezaPro.ttc"), "Geeza Pro", 700), loadFace(path.join(SYSTEM, "Supplemental/Arial Unicode.ttf"), "Arial Unicode MS", 400), loadFace(path.join(SYSTEM, "Apple Symbols.ttf"), "Apple Symbols", 400),
].filter(isFace);
export const fontFiles = [DISPLAY, BLACK, BOLD, ...others].map((face) => face.file);
const emoji = new Emoji();
export const emojiPicture = (code: number) => emoji.picture(code);

export const escapeXml = (text: string) => text.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);

/** Styled letters become plain ones; control, direction, joiner and private characters go. */
export function cleanText(text: string, limit = 80): string {
  const plain = [...plainName(text).slice(0, limit * 4)].map((char) => { const code = char.codePointAt(0)!; return (code >= 0x1d400 && code <= 0x1d7ff) || (code >= 0xff01 && code <= 0xff5e) ? char.normalize("NFKC") : char; }).join("");
  return [...plain.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\p{Cf}|\p{Co}|\p{Cs}|\p{Cn}|\p{Variation_Selector}|\u115f|\u1160|\u3164|\uffa0/gu, "")].slice(0, limit).join("").replace(/\s+/g, " ").trim();
}

const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u;
const EMOJI_WIDTH = 1.18;
interface Glyph { part: FontFace | "emoji"; char: string; width: number }
function glyphs(text: string, face: FontFace): Glyph[] {
  const list: Glyph[] = [];
  for (const char of cleanText(text)) {
    const code = char.codePointAt(0)!;
    if (/\p{Emoji_Modifier}|\p{Regional_Indicator}/u.test(char)) continue;
    if (/\p{Emoji_Presentation}/u.test(char) && emoji.picture(code)) { list.push({ part: "emoji", char, width: EMOJI_WIDTH }); continue; }
    // Spaces stay with the text before them, so a run is not cut for nothing.
    const last = list.at(-1)?.part;
    const found = char === " " && last && last !== "emoji" ? last : [face, BLACK, ...others].find((font) => font.width(code) !== null);
    if (found) list.push({ part: found, char, width: /\p{M}/u.test(char) ? 0 : found.width(code) ?? 0.3 });
    else if (EMOJI.test(char) && emoji.picture(code)) list.push({ part: "emoji", char, width: EMOJI_WIDTH });
  }
  while (list.at(-1)?.char === " ") list.pop();
  while (list[0]?.char === " ") list.shift();
  return list;
}
const total = (list: readonly Glyph[]) => list.reduce((sum, glyph) => sum + glyph.width, 0);
export const measure = (text: string, size: number, face: FontFace = DISPLAY) => total(glyphs(text, face)) * size;

/** Shrinks to the smallest size allowed, then shortens with an ellipsis. */
export function layout(text: string, options: { size: number; min?: number; max: number; face?: FontFace }): { size: number; width: number; parts: { part: FontFace | "emoji"; text: string; width: number }[] } {
  const face = options.face ?? DISPLAY; let list = glyphs(text, face);
  const size = Math.max(options.min ?? options.size, Math.min(options.size, Math.floor(options.max / Math.max(0.01, total(list)))));
  if (total(list) * size > options.max) {
    const dots: Glyph = { part: face, char: "…", width: face.width(0x2026) ?? 1 };
    while (list.length && (total(list) + dots.width) * size > options.max) list.pop();
    while (list.at(-1)?.char === " ") list.pop();
    list = [...list, dots];
  }
  const parts: { part: FontFace | "emoji"; text: string; width: number }[] = [];
  for (const glyph of list) {
    const last = parts.at(-1);
    if (last && last.part === glyph.part && glyph.part !== "emoji") { last.text += glyph.char; last.width += glyph.width; } else parts.push({ part: glyph.part, text: glyph.char, width: glyph.width });
  }
  return { size, width: total(list) * size, parts };
}
