import { useMemo, useState } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import { ARENA_BAN_MIN_POOL_SIZE, ARENA_MEGA_MIN_POOL_SIZE, ARENA_MEGA_MAX_POOL_SIZE, isArenaCardHardEligible, isChaosInfiniteElixirBattleMode, shouldPresetMirrorCard, arenaElixirRanges, effectiveMegaPoolSize, filterArenaCards, filterArenaCardsBeforeOverrides, type ArenaCard, type ArenaSettings } from "@draft-royale/shared";
import { Sheet } from "../site/ui";
import { deleteSavedSetup, readSavedSetups, saveSetupCopy } from "./savedSetups";
import { CardPicker } from "./components/CardPicker";
import { boardOf, modeTitle, presetOf, presetsFor, twistOf, withPreset } from "./components/rules";

interface SettingsEditorProps {
  cards: ArenaCard[];
  value: ArenaSettings;
  onSave: (value: ArenaSettings) => void;
  onClose: () => void;
}

type ListFilter = "cardKinds" | "rarities" | "families";
const pickSecondOptions = [10, 15, 30, 60, 90, 120];
const poolSizes = [16, 20, 24, 28, 32, 36];
const elixirPresets = [{ label: "Any", min: undefined, max: undefined }, { label: "1–3", min: 1, max: 3 }, { label: "4–6", min: 4, max: 6 }, { label: "7–10", min: 7, max: 10 }];
const orderFrom = (preferred: readonly string[]) => (left: string, right: string) => {
  const leftIndex = preferred.indexOf(left);
  const rightIndex = preferred.indexOf(right);
  if (leftIndex >= 0 || rightIndex >= 0) return (leftIndex < 0 ? preferred.length : leftIndex) - (rightIndex < 0 ? preferred.length : rightIndex);
  return left.localeCompare(right);
};
const title = (value: string) => ({
  "anti-air": "Anti-Air",
  "skeleton-bones": "Skeletons & Bones",
  "noble-royal": "Nobles & Royals",
  "siege-mechanical": "Siege & Machines",
}[value] ?? value.split("-").map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`).join(" "));
const cloneSettings = (settings: ArenaSettings): ArenaSettings => JSON.parse(JSON.stringify(settings)) as ArenaSettings;
const withBattleModeRules = (settings: ArenaSettings): ArenaSettings => isChaosInfiniteElixirBattleMode(settings.battleMode)
  ? { ...settings, specialForms: false, groupedSpecialRounds: false }
  : settings;

export function SettingsEditor({ cards, value, onSave, onClose }: SettingsEditorProps) {
  const [settings, setSettings] = useState<ArenaSettings>(() => withBattleModeRules({ ...value, mirrorMode: value.mirrorMode ?? false, poolSize: Math.min(value.poolSize, ARENA_MEGA_MAX_POOL_SIZE) }));
  const [custom, setCustom] = useState(() => presetOf(value) === null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [setups, setSetups] = useState(() => readSavedSetups().setups);
  const [setupName, setSetupName] = useState(""); const [setupProblem, setSetupProblem] = useState("");
  const elixirRanges = arenaElixirRanges(settings);
  const setElixirRanges = (ranges: ArenaSettings["elixirRanges"]) => setSettings((current) => ({ ...current, minElixir: undefined, maxElixir: undefined, elixirRanges: ranges }));
  const toggleElixirRange = (min: number, max: number) => {
    const selected = elixirRanges.some((range) => range.min === min && range.max === max);
    if (selected) setElixirRanges(elixirRanges.filter((range) => range.min !== min || range.max !== max));
    else if (elixirRanges.length < 32) setElixirRanges([...elixirRanges, { min, max }].sort((a, b) => a.min - b.min || a.max - b.max));
  };

  const options = useMemo(() => ({
    cardKinds: Array.from(new Set(cards.map((card) => card.kind))).sort(orderFrom(["troop", "spell", "building"])),
    rarities: Array.from(new Set(cards.map((card) => card.rarity))).sort(orderFrom(["common", "rare", "epic", "legendary", "champion"])),
    families: Array.from(new Set(cards.flatMap((card) => card.families))).sort(orderFrom(["goblin", "skeleton-bones", "noble-royal", "flying", "anti-air", "fire", "electric"])),
  }), [cards]);
  const hardEligibleCards = useMemo(() => cards.filter((card) => isArenaCardHardEligible(card, settings)), [cards, settings]);
  const eligibleCards = useMemo(() => filterArenaCards(cards, settings), [cards, settings]);
  const hardEligibleIds = useMemo(() => new Set(hardEligibleCards.map((card) => card.id)), [hardEligibleCards]);
  const hardIneligibleKeys = cards.filter((card) => !hardEligibleIds.has(card.id)).map((card) => card.key);
  const infiniteElixir = isChaosInfiniteElixirBattleMode(settings.battleMode);
  const mirror = Boolean(settings.mirrorMode); const quad = boardOf(settings) === "quad"; const megaBan = settings.mode === "mega" && twistOf(settings) === "ban";
  const presetMirror = shouldPresetMirrorCard(settings);
  const requiredCards = settings.mode === "triple" ? mirror ? presetMirror ? 21 : 24 : quad ? 64 : 48 : megaBan ? ARENA_BAN_MIN_POOL_SIZE : settings.mode === "classic" && presetMirror ? 14 : ARENA_MEGA_MIN_POOL_SIZE;
  const dealtCards = effectiveMegaPoolSize(settings, eligibleCards.length);
  const invalidRange = settings.minElixir !== undefined && settings.maxElixir !== undefined && settings.minElixir > settings.maxElixir;
  const catalogUnavailable = cards.length === 0;
  const tooSmall = !catalogUnavailable && eligibleCards.length < requiredCards;
  const grouped = settings.mode === "triple" && settings.specialForms && settings.groupedSpecialRounds;
  const groupedRequirements = mirror ? { evolution: 6, heroChampion: 3, base: presetMirror ? 12 : 15 } : quad ? { evolution: 16, heroChampion: 8, base: 40 } : { evolution: 12, heroChampion: 6, base: 30 };
  const groupedShortage = grouped && !catalogUnavailable && (
    eligibleCards.filter((card) => card.forms.some((form) => form.key === "evolution")).length < groupedRequirements.evolution
    || eligibleCards.filter((card) => card.forms.some((form) => form.key === "hero" || form.key === "champion")).length < groupedRequirements.heroChampion
    || eligibleCards.filter((card) => card.forms.some((form) => form.key === "base")).length < groupedRequirements.base
  );
  const blockingMessage = catalogUnavailable
    ? "Card data is still loading."
    : invalidRange
      ? "Minimum elixir cannot be higher than maximum elixir."
      : tooSmall
        ? `${modeTitle(settings)} needs ${requiredCards} cards. ${eligibleCards.length} fit these rules.`
        : groupedShortage
          ? "Too few Evo, Hero or plain cards for grouped rounds."
          : "";
  const toggleFilter = (key: ListFilter, option: string) => setSettings((current) => {
    const selected = current[key] ?? [];
    return { ...current, [key]: selected.includes(option) ? selected.filter((value) => value !== option) : [...selected, option] };
  });
  const resetFilters = () => setSettings((current) => {
    const next = { ...current };
    delete next.minElixir;
    delete next.maxElixir;
    delete next.elixirRanges;
    delete next.cardKinds;
    delete next.rarities;
    delete next.families;
    delete next.includeCards;
    delete next.excludeCards;
    return next;
  });
  const setExactPool = (selectedKeys: string[]) => setSettings((current) => {
    const selected = new Set(selectedKeys);
    const currentBaseline = filterArenaCardsBeforeOverrides(cards, current);
    const currentHardEligible = cards.filter((card) => isArenaCardHardEligible(card, current));
    const currentBaselineKeys = new Set(currentBaseline.map((card) => card.key));
    const includedCardIds = currentHardEligible.filter((card) => selected.has(card.key) && !currentBaselineKeys.has(card.key)).map((card) => card.id);
    const excludedCardIds = currentBaseline.filter((card) => !selected.has(card.key)).map((card) => card.id);
    return {
      ...current,
      includedCardIds: includedCardIds.length ? includedCardIds : undefined,
      excludedCardIds: excludedCardIds.length ? excludedCardIds : undefined,
    };
  });
  const resetPoolOverrides = () => setSettings((current) => {
    const next = { ...current };
    delete next.includedCardIds;
    delete next.excludedCardIds;
    return next;
  });
  const preset = presetOf(settings);
  const patch = (next: Partial<ArenaSettings>) => setSettings((current) => withBattleModeRules({ ...current, ...next }));
  const chips = (legend: string, key: ListFilter, values: string[]) => <fieldset className="rule-group"><legend>{legend}</legend><div className="rule-chips">{values.map((option) => <button type="button" className="chip" key={option} aria-pressed={(settings[key] ?? []).includes(option)} onClick={() => toggleFilter(key, option)}>{title(option)}</button>)}</div></fieldset>;
  const toggle = (label: string, on: boolean, change: (on: boolean) => void, disabled = false) => <label className="rule-row"><span>{label}</span><input className="switch" type="checkbox" checked={on} disabled={disabled} onChange={(event) => change(event.target.checked)} /></label>;

  return <Sheet title="Rules" onClose={onClose}>
    <div className="preset-grid" role="group" aria-label="Presets">{presetsFor(settings).map(({ key, label }) => <button type="button" className="chip" key={key} aria-pressed={preset === key} onClick={() => setSettings(withPreset(settings, key))}>{label}</button>)}</div>
    {setups.length > 0 && <div className="saved-rules">{setups.map((setup) => <span key={setup.id}><button type="button" className="chip" onClick={() => setSettings((current) => withBattleModeRules({ ...cloneSettings(setup.settings), battleMode: current.battleMode }))}>{setup.name}</button><button type="button" className="btn sm icon" aria-label={`Delete ${setup.name}`} onClick={() => setSetups(deleteSavedSetup(setups, setup.id).setups)}><Trash2 size={15} /></button></span>)}</div>}
    <button type="button" className="rule-row rule-more" aria-expanded={custom} onClick={() => setCustom(!custom)}><span>Customize</span><ChevronDown size={18} /></button>
    {custom && <div className="stack">
      <label className="rule-row"><span>Clock</span><select value={settings.timerMode ?? "per_pick"} onChange={(event) => patch({ timerMode: event.target.value as "per_pick" | "whole_draft" })}><option value="per_pick">Per pick</option><option value="whole_draft">Whole draft</option></select></label>
      <label className="rule-row"><span>Seconds</span><select value={settings.pickSeconds} onChange={(event) => patch({ pickSeconds: Number(event.target.value) })}>{[...new Set([...pickSecondOptions, settings.pickSeconds])].sort((a, b) => a - b).map((seconds) => <option key={seconds}>{seconds}</option>)}</select></label>
      {settings.mode === "mega" && <label className="rule-row"><span>Cards on the board</span><select value={settings.poolSize} onChange={(event) => patch({ poolSize: Number(event.target.value) })}>{[...new Set([...poolSizes, settings.poolSize])].filter((size) => !megaBan || size >= ARENA_BAN_MIN_POOL_SIZE).sort((a, b) => a - b).map((size) => <option key={size}>{size}</option>)}</select></label>}
      {presetsFor(settings).some(({ key }) => key === "mirror") && toggle("Same deck for both", mirror, (on) => patch({ mirrorMode: on }))}
      {toggle("Evos and Heroes", settings.specialForms && !infiniteElixir, (on) => patch({ specialForms: on, ...(on ? {} : { groupedSpecialRounds: false }) }), infiniteElixir)}
      {settings.mode === "triple" && toggle("Evo and Hero rounds first", Boolean(settings.groupedSpecialRounds), (on) => patch({ groupedSpecialRounds: on }), infiniteElixir || !settings.specialForms)}
      <fieldset className="rule-group"><legend>Elixir</legend><div className="rule-chips">{elixirPresets.map(({ label, min, max }) => <button type="button" className="chip" key={label} aria-pressed={min === undefined ? !elixirRanges.length : elixirRanges.some((range) => range.min === min && range.max === max)} onClick={() => min === undefined || max === undefined ? setElixirRanges([]) : toggleElixirRange(min, max)}>{label}</button>)}</div></fieldset>
      {chips("Type", "cardKinds", options.cardKinds)}{chips("Rarity", "rarities", options.rarities)}{chips("Theme", "families", options.families)}
      <button type="button" className="rule-row rule-more" aria-expanded={poolOpen} onClick={() => setPoolOpen(!poolOpen)}><span>Card by card</span><small className="dim">{eligibleCards.length} cards{settings.mode === "mega" && !tooSmall ? `, ${dealtCards} dealt` : ""}</small><ChevronDown size={18} /></button>
      {poolOpen && <CardPicker cards={cards} selectedKeys={eligibleCards.map((card) => card.key)} onSelectedKeysChange={setExactPool} disabledKeys={hardIneligibleKeys} />}
      <div className="row"><button type="button" className="btn sm" onClick={() => { resetFilters(); resetPoolOverrides(); }}>Clear card filters</button></div>
      <form className="row" onSubmit={(event) => { event.preventDefault(); const result = saveSetupCopy(setups, setupName, settings); setSetupProblem(result.error ?? ""); if (result.saved) { setSetups(result.setups); setSetupName(""); } }}><input className="text-field" maxLength={40} value={setupName} onChange={(event) => setSetupName(event.target.value)} placeholder="Name these rules" aria-label="Name these rules" /><button className="btn" disabled={!setupName.trim() || Boolean(blockingMessage)}>Save</button></form>
      {setupProblem && <p className="loss small" role="alert">{setupProblem}</p>}
    </div>}
    <div className="sheet-foot">{blockingMessage && <p className="loss small" role="alert">{blockingMessage}</p>}<button type="button" className="btn gold big" disabled={Boolean(blockingMessage)} onClick={() => onSave(withBattleModeRules(settings))}>Done</button></div>
  </Sheet>;
}
