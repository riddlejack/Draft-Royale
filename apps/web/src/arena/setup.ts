import { arenaVariant, DEFAULT_ARENA_SETTINGS, type ArenaSettings } from "@draft-royale/shared";
import { storage } from "./client";

/** The draft this visitor last set up. */
export function readSettings(): ArenaSettings {
  const saved = storage.get<Partial<ArenaSettings>>("settings", {});
  const settings = { ...DEFAULT_ARENA_SETTINGS, ...saved, poolSize: Math.min(36, saved.poolSize ?? 36) };
  // Setups from before a draft was a board and a twist are read as one.
  return { ...settings, offerSize: undefined, blind: false, twist: undefined, ...arenaVariant(settings) };
}
