import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Renderer } from "../share/renderer.js";

const WIDTH = 285; const HEIGHT = 420; const SMALL = 200;
const MAX_BYTES = 3 * 1024 * 1024;
/** The only place pictures come from: the game's own server, as the card list spells it. */
const SOURCE = /^https:\/\/api-assets\.clashroyale\.com\/(?:cards|cardevolutions|cardheroes)\/\d{2,4}\/[\w-]{10,100}\.png$/;
/** A picture that failed to decode draws as an empty canvas, which packs into almost nothing. */
const BLANK = 4000;

export const ART_PREFIX = "/assets/royale/cards/";
/** True when a card picture is in the release or was downloaded since. */
export const cardAssetExists = (root: string, artFolder: string | undefined, asset: string) =>
  existsSync(path.join(root, "public", asset)) || (artFolder !== undefined && asset.startsWith(ART_PREFIX) && existsSync(path.join(artFolder, asset.slice(ART_PREFIX.length))));

export type Draw = (svg: string) => Promise<Buffer>;
export async function withDrawing<T>(work: (draw: Draw) => Promise<T>): Promise<T> {
  // A thread of its own, so a new season's cards never wait behind share images; it ends with the batch.
  const renderer = new Renderer({ threads: 1 });
  try { return await work((svg) => renderer.render(svg)); } finally { renderer.close(); }
}

export async function writeWhole(file: string, data: Buffer | string) {
  await mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, data); await rename(part, file);
}

/** Downloads one picture and keeps it at both sizes. Throws, leaving nothing behind, unless it is a real picture. */
export async function saveArt(url: unknown, name: string, folder: string, draw: Draw, fetcher: typeof fetch): Promise<void> {
  if (typeof url !== "string" || !SOURCE.test(url)) throw new Error("no usable picture address");
  const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`picture answered ${response.status}`); }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) { await response.body?.cancel(); throw new Error("picture is too large"); }
  const source = Buffer.from(await response.arrayBuffer());
  if (source.length > MAX_BYTES) throw new Error("picture is too large");
  if (source.length < 24 || source.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a PNG");
  const [width, height] = [source.readUInt32BE(16), source.readUInt32BE(20)];
  if (width < 100 || height < 100 || width > 2000 || height > 2000) throw new Error(`picture is ${width} by ${height}`);
  const sized = (to: number) => draw(`<svg xmlns="http://www.w3.org/2000/svg" width="${to}" height="${Math.round(to * HEIGHT / WIDTH)}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><image width="${WIDTH}" height="${HEIGHT}" href="data:image/png;base64,${source.toString("base64")}"/></svg>`);
  const small = await sized(SMALL);
  if (small.length < BLANK) throw new Error("picture is damaged");
  const full = width === WIDTH && height === HEIGHT ? source : await sized(WIDTH);
  await writeWhole(path.join(folder, "s", `${name}.png`), small);
  await writeWhole(path.join(folder, `${name}.png`), full);
}
