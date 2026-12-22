import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.resolve(import.meta.dirname, "..");
const sheets = (folder: string) => readdirSync(path.join(src, folder), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css")).map((file) => `${folder}/${file}`);
/** The draft screens are one page and share their names; site.css is meant for everyone. */
const pageOf = (file: string) => file.startsWith("arena/") ? "arena" : file;

describe("page styles", () => {
  it("do not style the same class on two pages, because every visited page's styles stay loaded", () => {
    const users = new Map<string, Set<string>>();
    for (const file of [...sheets("site"), ...sheets("arena")].filter((name) => name !== "site/site.css")) {
      const css = readFileSync(path.join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      // Only selectors that are nothing but one class: ".modes" reaches other pages, ".play .modes" does not.
      for (const [, selectors] of css.matchAll(/([^{};]+)\{/g)) for (const [, name] of (selectors ?? "").split(",").flatMap((one) => [...one.trim().matchAll(/^\.([\w-]+)$/g)])) users.set(name!, (users.get(name!) ?? new Set()).add(pageOf(file)));
    }
    expect([...users].filter(([, pages]) => pages.size > 1).map(([name, pages]) => `${name}: ${[...pages].join(", ")}`)).toEqual([]);
  });
});
