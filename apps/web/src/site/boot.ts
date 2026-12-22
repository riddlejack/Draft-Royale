import type { ArenaCatalogResponse } from "@draft-royale/shared";

/** What the server put into the page: the answers it was drawn from, so the first render here needs no request. */
export interface Boot {
  path: string; search: string; /** Changes with every release. */ release: string; /** When it was drawn. */ at: number;
  me: { tag: string; name: string } | null; /** The level this visitor judges decks at. */ level: number | null;
  /** False while the offline copy is switched off. */ worker: boolean;
  catalog: ArenaCatalogResponse; data: Record<string, unknown>;
}
let boot: Boot | null = null; let frozen: number | null = null;
export const readBoot = () => boot;
export function setBoot(next: Boot | null) { boot = next; }
/** The time as the page tells it. While the server's HTML is being taken over, "5m ago" has to read as it did there. */
export const nowMs = () => frozen ?? Date.now();
export function freezeClock(at: number | null) { frozen = at; }
