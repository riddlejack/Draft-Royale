import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { Resvg } from "@resvg/resvg-js";
import jpeg from "jpeg-js";

/** Text stays sharp at this quality, at about a quarter of the size of a PNG. */
const QUALITY = 88;
// Runs on its own thread: drawing takes long enough to hold up live drafts. Kept free of local imports so it loads the same from source and from a build.
const { cards, cardArt, fontFiles, format } = workerData as { format: "png" | "jpeg"; cards: string; cardArt?: string; fontFiles: string[] };
const pictures = new Map<string, string>();
function picture(file: string): string {
  const known = pictures.get(file);
  if (known !== undefined) return known;
  let data = "";
  for (const at of [`${cards}/${file}`, ...(cardArt && file.startsWith("cards/") ? [`${cardArt}/${file.slice(6)}`] : [])]) {
    try { data = `data:image/png;base64,${readFileSync(at).toString("base64")}`; break; } catch { /* A card without art leaves its place empty. */ }
  }
  if (pictures.size > 80) pictures.delete(pictures.keys().next().value!);
  pictures.set(file, data);
  return data;
}
parentPort!.on("message", ({ id, svg, scale }: { id: number; svg: string; scale?: number }) => {
  try {
    // Player names are escaped, so none of them can spell an attribute and have a file read.
    const full = svg.replace(/href="art:((?:cards|ui)\/[\w-]+\.png)"/g, (_match, file: string) => `href="${picture(file)}"`);
    const drawn = new Resvg(full, { font: { loadSystemFonts: false, fontFiles, defaultFontFamily: "Nunito Sans" }, ...(scale ? { fitTo: { mode: "zoom" as const, value: scale } } : {}) }).render();
    parentPort!.postMessage({ id, image: format === "png" ? drawn.asPng() : jpeg.encode({ data: drawn.pixels, width: drawn.width, height: drawn.height }, QUALITY).data });
  } catch (error) { parentPort!.postMessage({ id, error: error instanceof Error ? error.message : "Drawing failed" }); }
});
