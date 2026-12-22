import { memo, useMemo, type CSSProperties } from "react";
import { Ban } from "lucide-react";
import { arenaElixirAccessibleLabel, type ArenaCard, type ArenaForm } from "@draft-royale/shared";
import { ArenaCardFace } from "./ArenaCardFace";

export type CellOwner = "you" | "rival" | "banned" | "";
const formsOf = (list: string) => list ? list.split(",") as ArenaForm[] : [];

/** One card on the table. Everything it shows arrives as a plain value, so a pick draws the cards that changed and no others. */
export const BoardCell = memo(function BoardCell({ card, index, form, legal, forms, owner, bannedBy, theirName, label, own, lifted, blocked, given, target, disabled, onPress }: {
  card: ArenaCard; index: number; form: ArenaForm; /** Comma-separated forms that can be taken now, and all the special ones. */ legal: string; forms: string;
  owner: CellOwner; bannedBy: "you" | "rival" | ""; theirName: string; label?: string; own: boolean; lifted: boolean; blocked: boolean; given: boolean; /** Can be banned at this moment. */ target: boolean; disabled: boolean; onPress: (cardKey: string) => void;
}) {
  const [open, all] = useMemo(() => [formsOf(legal), formsOf(forms)], [legal, forms]);
  const state = owner === "banned" ? `, banned by ${bannedBy === "you" ? "you" : theirName}` : owner ? `, taken by ${owner === "you" ? "you" : theirName}` : blocked ? ", unavailable" : "";
  return <button type="button" className={`cell ${owner ? `is-taken by-${owner}` : ""} ${lifted ? "is-lifted" : ""} ${blocked ? "is-blocked" : ""} ${given ? "is-given" : ""} ${target ? "is-target" : ""}`} style={{ "--i": index } as CSSProperties} data-card={card.key} {...(own ? { "data-own-cell": "" } : {})}
    disabled={disabled} aria-pressed={disabled ? undefined : lifted} onClick={() => onPress(card.key)} aria-label={`${card.name}, ${arenaElixirAccessibleLabel(card.elixir)}${state}`}>
    <ArenaCardFace card={card} form={form} legalForms={owner ? [] : open} blockedForms={owner ? [] : all} imageProps={{ decoding: "sync" }} />
    {owner === "banned" ? <span className="cell-ban" aria-hidden="true"><Ban /></span> : owner && <span className="cell-owner" aria-hidden="true">{owner === "you" ? "You" : "Them"}</span>}
    {label !== undefined && <span className="cell-name">{label}</span>}
  </button>;
});
