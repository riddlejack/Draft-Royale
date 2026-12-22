import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./site/App";
import { seedAnswers } from "./site/api";
import { freezeClock, setBoot, type Boot } from "./site/boot";
import { tellServer } from "./site/me";
import { upgradeLegacyLocation } from "./site/router";
import { isLoadingAhead, loadPage, reloadOnce } from "./site/routes";
import { warmUp } from "./site/warm";

window.addEventListener("vite:preloadError", (event) => { if (!isLoadingAhead() && reloadOnce()) event.preventDefault(); });
const root = document.getElementById("root")!; const sent = document.getElementById("boot")?.textContent;
const boot = sent ? JSON.parse(sent) as Boot : null;
setBoot(boot); if (boot) seedAnswers(boot.data, boot.at);
/** Pages that open on choices kept in this browser. The server cannot know those, so its picture of them is replaced instead of taken over. */
const choices = () => { try { return Object.keys(localStorage).some((key) => key.startsWith("draft-royale:") && !/:(me|me-removed|recent-players|target-level)$/.test(key)); } catch { return false; } };
upgradeLegacyLocation();
const { pathname, search, hash } = window.location;
const drawn = Boolean(boot && root.firstElementChild) && boot!.path === pathname && boot!.search === search && !hash && !window.history.state && !(/^\/(draft|build|roulette|saved|mirror|me)/.test(pathname) && choices());
const app = <React.StrictMode><App /></React.StrictMode>;
void loadPage(pathname).catch(() => undefined).then(() => {
  document.documentElement.classList.remove("hold");
  if (drawn) { freezeClock(boot!.at); ReactDOM.hydrateRoot(root, app, { onRecoverableError: (error) => console.warn("Page drawn again:", error) }); }
  else ReactDOM.createRoot(root).render(app);
  tellServer(); void warmUp();
});
