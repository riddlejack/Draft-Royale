import type { SocialPresence } from "@draft-royale/shared";

/** A page says it is still there every 30 seconds. After this long without a word it has gone. */
export const PRESENCE_TTL_MS = 100_000;
/** A page left open behind other windows counts as away for this long, and then as gone. */
export const PRESENCE_AWAY_MS = 15 * 60_000;
/** Moving to another page or losing signal for a moment is not leaving. */
const REJOIN_MS = 5_000;
const MAX_PAGES = 12;

interface Page { is: Exclude<SocialPresence, "offline">; since: number; heardAt: number; streams: number }

/** Who has the site open right now. Held in memory only: after a restart every open page reports in again. */
export function createPresence(options: { now: () => number; onChange: (profileId: string) => void; onGone: (profileId: string, seenAt: number) => void }) {
  const { now } = options;
  const people = new Map<string, { pages: Map<string, Page>; shown: SocialPresence; seenAt: number }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const settle = (profileId: string) => {
    const person = people.get(profileId); if (!person) return;
    const at = now();
    for (const [id, page] of person.pages) if (at - page.heardAt > PRESENCE_TTL_MS && !(page.is === "away" && page.streams > 0)) person.pages.delete(id);
    // Browsers let a page behind others speak only now and then, so its open connection speaks for it.
    // A forgotten page keeps reporting in, so it stays on the list and only stops counting.
    const open = [...person.pages.values()].filter((page) => page.is !== "away" || at - page.since <= PRESENCE_AWAY_MS).map((page) => page.is);
    const next: SocialPresence = open.includes("drafting") ? "drafting" : open.includes("online") ? "online" : open.length ? "away" : "offline";
    if (!person.pages.size) people.delete(profileId);
    if (next === person.shown) return;
    person.shown = next;
    // This also runs from timers, where nothing else would catch a failed write.
    try { if (next === "offline") options.onGone(profileId, person.seenAt); options.onChange(profileId); }
    catch (error) { console.error("Presence was not passed on:", error); }
  };
  const mark = (profileId: string, id: string, is: Page["is"], streams = 0) => {
    const at = now();
    const person = people.get(profileId) ?? { pages: new Map<string, Page>(), shown: "offline" as SocialPresence, seenAt: at };
    people.set(profileId, person);
    const page = person.pages.get(id);
    person.pages.delete(id);
    person.pages.set(id, { is, since: page?.is === is ? page.since : at, heardAt: at, streams: (page?.streams ?? 0) + streams });
    if (person.pages.size > MAX_PAGES) person.pages.delete(person.pages.keys().next().value as string);
    if (is !== "away") person.seenAt = at;
    settle(profileId);
  };
  const sweep = () => { for (const profileId of [...people.keys()]) settle(profileId); };
  const sweeper = setInterval(sweep, 15_000); sweeper.unref?.();

  return {
    mark,
    sweep,
    /** Counts one open connection from a page. The returned function ends it. */
    connect(profileId: string, id: string, is: Page["is"]) {
      mark(profileId, id, is, 1);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        const page = people.get(profileId)?.pages.get(id); if (!page) return;
        page.streams -= 1;
        const timer = setTimeout(() => {
          timers.delete(timer);
          const current = people.get(profileId)?.pages.get(id);
          if (!current || current.streams > 0) return;
          people.get(profileId)!.pages.delete(id); settle(profileId);
        }, REJOIN_MS);
        timer.unref?.(); timers.add(timer);
      };
    },
    of: (profileId: string): SocialPresence => people.get(profileId)?.shown ?? "offline",
    /** Everyone still here, with the moment they were last active. */
    everyone: () => [...people].map(([profileId, person]) => ({ profileId, seenAt: person.seenAt })),
    forget(profileId: string) { people.delete(profileId); },
    close() { clearInterval(sweeper); timers.forEach(clearTimeout); timers.clear(); people.clear(); },
  };
}
