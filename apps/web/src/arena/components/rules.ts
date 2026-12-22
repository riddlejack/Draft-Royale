import { ARENA_BLIND_SECONDS, ARENA_MEGA_MAX_POOL_SIZE, arenaElixirRanges, arenaTwistsFor, arenaVariant, battleLabel, DEFAULT_ARENA_SETTINGS, isChaosBattleMode, type ArenaMode, type ArenaSettings, type ArenaTwistChoice, type FriendlyMode } from "@draft-royale/shared";

export const CHAOS_MODE = "Chaos Infinite Elixir";
/** A draft is one board and at most one twist. Quad is Triple with four cards on offer, so stored rooms keep one short list of modes. */
export type DraftBoard = ArenaMode | "quad";
export type DraftTwist = "none" | ArenaTwistChoice;
/** Either one, for a tile that opens a draft with a single choice. A twist alone means Mega. */
export type DraftMode = DraftBoard | ArenaTwistChoice;
/** A card lying face down on a tile. */
export const BACK = "back";
export interface DraftFormat<Key extends string = DraftMode> { key: Key; title: string; note: string; cards: string[] }
export const BOARDS: DraftFormat<DraftBoard>[] = [
  { key: "mega", title: "Mega", note: "36 cards, take turns", cards: ["knight-hero", "pekka-ev1", "hog-rider", "wizard-ev1", "goblin-barrel-ev1"] },
  { key: "triple", title: "Triple", note: "1 of 3, eight times", cards: ["baby-dragon", "mega-knight-ev1", "balloon"] },
  { key: "quad", title: "Quad", note: "1 of 4, eight times", cards: ["giant", "musketeer", "fireball"] },
  { key: "classic", title: "Classic", note: "Keep one, give one", cards: ["prince", "dark-prince"] },
];
export const TWISTS: DraftFormat<DraftTwist>[] = [
  { key: "none", title: "None", note: "Just draft", cards: ["knight"] },
  { key: "blind", title: "Blind", note: "Hidden picks", cards: [BACK, "witch-ev1", BACK] },
  { key: "sabotage", title: "Sabotage", note: "Build their deck", cards: ["elixir-collector", "goblin-gang", "clone"] },
  { key: "steal", title: "Steal", note: "Take their card", cards: ["bandit", "mega-knight", "miner"] },
  { key: "ban", title: "Ban", note: "3 bans each", cards: ["hog-rider", "electro-wizard", "the-log"] },
];
export const formatOf = (mode: DraftMode) => [...BOARDS, ...TWISTS].find((format) => format.key === mode)! as DraftFormat;
const isBoard = (mode: DraftMode): mode is DraftBoard => BOARDS.some(({ key }) => key === mode);
type ModeSettings = Pick<ArenaSettings, "mode" | "blind" | "mirrorMode" | "offerSize"> & { twist?: string };
export const boardOf = (settings: ModeSettings): DraftBoard => arenaVariant(settings).offerSize === 4 ? "quad" : settings.mode;
export const twistOf = (settings: ModeSettings): DraftTwist => { const { blind, twist } = arenaVariant(settings); return twist ?? (blind ? "blind" : "none"); };
export const twistsFor = (board: DraftBoard): readonly DraftTwist[] => ["none", ...arenaTwistsFor(board === "quad" ? "triple" : board)];
export const modeTitle = (settings: ModeSettings) => `${[twistOf(settings), boardOf(settings)].filter((key) => key !== "none").map((key) => formatOf(key as DraftMode).title).join(" ")} Draft`;
/** What you do and what they can do to you, in one line. `brief` is for the draft itself, where the rest is on screen. */
export function twistLine(settings: ModeSettings, brief = false): string {
  const mega = settings.mode === "mega";
  switch (twistOf(settings)) {
    case "blind": return mega ? brief ? "Same cards. You can both take the same one." : "Same cards for both. You can both take the same one." : "You see nothing of theirs until the end.";
    case "sabotage": return "You pick their deck. They pick yours.";
    case "steal": return mega || brief ? "Once each, take a card from the other deck." : "Once each, take a card from the other deck and leave one of yours.";
    case "ban": return brief ? mega ? "3 bans each, on any turn." : "Ban a card before they pick." : mega ? "3 bans each, any time. A banned card is gone for both." : "3 bans each. Ban a card they are about to pick from.";
    default: return settings.mirrorMode ? "Every pick goes into both decks." : { mega: "Take turns. A picked card is gone.", triple: "You each get your own cards.", quad: "You each get your own cards.", classic: "Keep one. The other goes to them." }[boardOf(settings)];
  }
}
/** Where the drafted decks are taken, as shown in the lobby and on the result. */
export const battleTitle = (settings: Pick<ArenaSettings, "battleMode">) => `Friendly battle · ${battleLabel(settings.battleMode)}`;
/** Friendly modes that take a deck of your own, one player each side. A plain 1v1 is always there. */
export const openBattles = (friendly: readonly FriendlyMode[] | undefined) => {
  const open = (friendly ?? []).filter((mode) => mode.ownDeck && !mode.duo && battleLabel(mode.label) !== "1v1").map((mode) => mode.label);
  return [DEFAULT_ARENA_SETTINGS.battleMode, ...new Set(open)];
};
/** Chaos modes draft from their own smaller pool without Evos; leaving one brings them back. */
export const withBattle = (settings: ArenaSettings, battleMode: string): ArenaSettings => battleMode === settings.battleMode ? settings
  : { ...settings, battleMode, ...(isChaosBattleMode(battleMode) ? { specialForms: false, groupedSpecialRounds: false } : isChaosBattleMode(settings.battleMode) ? { specialForms: true } : {}) };

export type Preset = "standard" | "base" | "mirror";
export const PRESETS: { key: Preset; label: string }[] = [{ key: "standard", label: "Standard" }, { key: "base", label: "No evos" }, { key: "mirror", label: "Mirror" }];
const clockOf = (board: DraftBoard, twist: DraftTwist) => board !== "mega" ? { timerMode: "whole_draft", pickSeconds: 60 } as const : twist === "blind" ? { timerMode: "whole_draft", pickSeconds: ARENA_BLIND_SECONDS } as const : { timerMode: "per_pick", pickSeconds: 15 } as const;

/** Mirror gives both players one shared deck, which leaves nothing to hide, ban, steal or hand over. */
export const presetsFor = (settings: ModeSettings) => PRESETS.filter(({ key }) => key !== "mirror" || twistOf(settings) === "none");
const variantFields = (board: DraftBoard, twist: DraftTwist) => ({ mode: board === "quad" ? "triple" as const : board, offerSize: board === "quad" ? 4 as const : undefined, blind: twist === "blind", twist: twist === "none" || twist === "blind" ? undefined : twist });

export function withPreset(settings: ModeSettings & { battleMode?: string }, preset: Preset): ArenaSettings {
  const board = boardOf(settings); const twist = twistOf(settings); const battleMode = settings.battleMode ?? DEFAULT_ARENA_SETTINGS.battleMode;
  return { ...DEFAULT_ARENA_SETTINGS, ...variantFields(board, twist), ...clockOf(board, twist), specialForms: preset !== "base" && !isChaosBattleMode(battleMode), mirrorMode: preset === "mirror", battleMode };
}
/** Changing board or twist keeps the chosen rules, and takes a new clock only when this draft is timed another way. */
function withVariant(settings: ArenaSettings, board: DraftBoard, wanted: DraftTwist): ArenaSettings {
  const twist = twistsFor(board).includes(wanted) ? wanted : "none"; const was = boardOf(settings);
  const clock = clockOf(board, twist); const before = clockOf(was, twistOf(settings));
  return { ...settings, ...variantFields(board, twist), ...(clock.pickSeconds === before.pickSeconds && clock.timerMode === before.timerMode ? {} : clock), ...(board === was ? {} : { groupedSpecialRounds: false }), ...(twist === "none" ? {} : { mirrorMode: false }), ...(twist === "ban" && board === "mega" ? { poolSize: ARENA_MEGA_MAX_POOL_SIZE } : {}) };
}
export const withBoard = (settings: ArenaSettings, board: DraftBoard) => withVariant(settings, board, twistOf(settings));
export const withTwist = (settings: ArenaSettings, twist: DraftTwist) => withVariant(settings, boardOf(settings), twist);
export const withMode = (settings: ArenaSettings, mode: DraftMode) => isBoard(mode) ? withVariant(settings, mode, "none") : withVariant(settings, "mega", mode);

const filterCount = (settings: ArenaSettings) => arenaElixirRanges(settings).length + [settings.cardKinds, settings.rarities, settings.families, settings.includeCards, settings.excludeCards, settings.includedCardIds, settings.excludedCardIds].filter((list) => list?.length).length;
export function presetOf(settings: ArenaSettings): Preset | null {
  const match = presetsFor(settings).find(({ key }) => { const want = withPreset(settings, key); return want.specialForms === settings.specialForms && want.mirrorMode === Boolean(settings.mirrorMode); });
  return match && !filterCount(settings) && !settings.groupedSpecialRounds ? match.key : null;
}
export function rulesSummary(settings: ArenaSettings) {
  const preset = presetOf(settings);
  return [PRESETS.find(({ key }) => key === preset)?.label ?? "Custom", `${settings.pickSeconds}s ${settings.timerMode === "whole_draft" ? "draft" : "per pick"}`, ...(settings.mode === "mega" ? [`${settings.poolSize} cards`] : []), ...(settings.groupedSpecialRounds ? ["Evo rounds"] : [])].join(" · ");
}
/** The server reads a missing field as "leave as it is", so cleared filters are sent as null. */
export const settingsPatch = (settings: ArenaSettings) => ({ ...settings, blind: settings.blind ?? false, twist: settings.twist ?? null, offerSize: settings.offerSize ?? null, elixirRanges: settings.elixirRanges ?? null, minElixir: settings.minElixir ?? null, maxElixir: settings.maxElixir ?? null, includeCards: settings.includeCards ?? null, excludeCards: settings.excludeCards ?? null, includedCardIds: settings.includedCardIds ?? null, excludedCardIds: settings.excludedCardIds ?? null, cardKinds: settings.cardKinds ?? null, rarities: settings.rarities ?? null, families: settings.families ?? null });
