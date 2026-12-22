import type { CSSProperties, ImgHTMLAttributes } from "react";
import { arenaElixirAccessibleLabel, arenaElixirDisplay, type ArenaCard, type ArenaForm } from "@draft-royale/shared";
import "./ArenaCardFace.css";

const fallbackAsset = (card: ArenaCard) => `/assets/placeholder-card.svg#${card.key}`;

export function assetForForm(card: ArenaCard, form: ArenaForm = "base") {
  return card.forms.find((candidate) => candidate.key === form)?.asset
    ?? card.forms.find((candidate) => candidate.key === "base")?.asset
    ?? card.forms[0]?.asset
    ?? fallbackAsset(card);
}

export const formLabel: Record<ArenaForm, string> = { base: "Base", evolution: "Evo", hero: "Hero", champion: "Champion" };

export function FormIcon({ form }: { form: ArenaForm }) {
  if (form === "base") return null;
  return <svg className={`form-icon is-${form}`} viewBox="0 0 24 24" aria-hidden="true"><path d={form === "evolution" ? "M12 2l8 10-8 10L4 12z" : "M3 7l5 4 4-7 4 7 5-4-2 12H5z"} /></svg>;
}

interface ArenaCardFaceProps {
  card: ArenaCard;
  form?: ArenaForm;
  muted?: boolean;
  selected?: boolean;
  /** Special forms to mark on the art. */
  legalForms?: readonly ArenaForm[];
  /** Marks that exist on the card but cannot be used now. */
  blockedForms?: readonly ArenaForm[];
  className?: string;
  style?: CSSProperties;
  imageProps?: Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "alt">;
}

export function ArenaCardFace({ card, form = "base", muted = false, selected = false, legalForms = [], blockedForms = [], className = "", style, imageProps }: ArenaCardFaceProps) {
  const marks = card.forms.map(({ key }) => key).filter((key) => key !== "base" && (legalForms.includes(key) || blockedForms.includes(key)));
  const art = assetForForm(card, form);
  return <span className={`arena-card-face ${muted ? "is-muted" : ""} ${selected ? "is-selected" : ""} ${className}`} style={{ "--art": `url("${art}")`, ...style } as CSSProperties}>
    <img {...imageProps} className={`arena-card-art ${imageProps?.className ?? ""}`} src={art} alt="" draggable={false} onError={(event) => {
      const image = event.currentTarget;
      if (!image.src.endsWith("/_invalid.png")) image.src = "/assets/placeholder-card.svg";
      imageProps?.onError?.(event);
    }} />
    <span className="arena-elixir" aria-label={arenaElixirAccessibleLabel(card.elixir)}><span className="arena-elixir-value" aria-hidden="true">{arenaElixirDisplay(card.elixir)}</span></span>
    {marks.length > 0 && <span className="arena-form-marks" aria-label={`Forms: ${marks.map((key) => formLabel[key]).join(", ")}`}>{marks.map((key) => <span className={`arena-form-mark ${legalForms.includes(key) ? "" : "is-blocked"}`} key={key}><FormIcon form={key} /></span>)}</span>}
  </span>;
}
