import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { App } from "./App";
import { forgetAnswers, noteWanted, seedAnswers } from "./api";
import { freezeClock, setBoot, type Boot } from "./boot";
import { findRoute, loadEveryPage } from "./routes";

/** Runs on the server, which gives it its own empty `window`. Everything here happens in one go, so visitors never mix. */
export const ready = loadEveryPage().then(() => undefined);
export const fileFor = (path: string) => findRoute(path)?.file ?? null;
export function render(boot: Boot): { html: string; wanted: string[] } {
  const wanted = new Set<string>();
  Object.assign(window, { location: { origin: "https://draft-royale.com", pathname: boot.path, search: boot.search, hash: "" } });
  setBoot(boot); seedAnswers(boot.data, boot.at); freezeClock(boot.at); noteWanted(wanted);
  try { return { html: renderToString(<StrictMode><App /></StrictMode>), wanted: [...wanted] }; }
  finally { noteWanted(null); freezeClock(null); forgetAnswers(); setBoot(null); }
}
