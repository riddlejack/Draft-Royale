import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Check, ChevronDown } from "lucide-react";
import "./filters.css";

/** Drop-down menus shared by every list of cards or decks. */
export interface Choice<T extends string> { value: T; label: string; icon?: ReactNode; /** How many results the choice leaves; zero dims it. */ count?: number; /** Starts a titled section above this choice. */ section?: string }

/** A chip that opens a small panel under itself. `value` is what is chosen now and replaces the label. */
export function Menu({ label, value, icon, wide = false, children }: { label: string; value?: string; icon?: ReactNode; wide?: boolean; children: ReactNode | ((close: () => void) => ReactNode) }) {
  const [open, setOpen] = useState(false); const root = useRef<HTMLDivElement>(null); const button = useRef<HTMLButtonElement>(null); const panel = useRef<HTMLDivElement>(null); const id = useId();
  const close = () => { setOpen(false); button.current?.focus({ preventScroll: true }); };
  // Placed in the window, so a scrolling row of chips cannot cut it off.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const at = button.current?.getBoundingClientRect(); const box = panel.current;
      if (!at || !box) return;
      if (at.bottom < 0 || at.top > innerHeight) { setOpen(false); return; }
      const below = innerHeight - at.bottom - 20; const up = below < 220 && at.top > below;
      box.style.maxHeight = `${Math.max(160, Math.min(460, up ? at.top - 20 : below))}px`;
      box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8))}px`;
      box.style.top = up ? `${at.top - box.offsetHeight - 6}px` : `${at.bottom + 6}px`;
    };
    place(); addEventListener("resize", place); addEventListener("scroll", place, true);
    return () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); close(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []); if (!items.length) return;
      event.preventDefault(); const from = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(from + (event.key === "ArrowDown" ? 1 : items.length - (from < 0 ? 0 : 1))) % items.length]?.focus();
    };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", keys, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", keys, true); };
  }, [open]);
  return <div className="menu" ref={root}>
    <button type="button" ref={button} className={`chip menu-chip${value ? " on" : ""}`} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={value ? `${label}: ${value}` : undefined} onClick={() => setOpen(!open)}>{icon}<span className="truncate">{value || label}</span><ChevronDown size={15} /></button>
    {open && <div className={`menu-panel${wide ? " is-wide" : ""}`} id={id} ref={panel} role="group" aria-label={label}>{typeof children === "function" ? children(close) : children}</div>}
  </div>;
}

function Row<T extends string>({ choice, on, press }: { choice: Choice<T>; on: boolean; press: () => void }) {
  return <>{choice.section && <p className="menu-section">{choice.section}</p>}<button type="button" className={`menu-row${choice.count === 0 && !on ? " is-empty" : ""}`} aria-pressed={on} onClick={press}>{choice.icon}<span>{choice.label}</span>{choice.count !== undefined && <small>{choice.count}</small>}<Check size={17} className="menu-tick" /></button></>;
}

/** Any number of choices; an empty list means no filter. */
export function MultiMenu<T extends string>({ label, choices, value, onChange, icon }: { label: string; choices: readonly Choice<T>[]; value: readonly T[]; onChange: (next: T[]) => void; icon?: ReactNode }) {
  const names = choices.filter((choice) => value.includes(choice.value)).map((choice) => choice.label);
  return <Menu label={label} icon={icon} value={names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0]}>
    {choices.map((choice) => <Row key={choice.value} choice={choice} on={value.includes(choice.value)} press={() => onChange(value.includes(choice.value) ? value.filter((entry) => entry !== choice.value) : [...value, choice.value])} />)}
    {value.length > 0 && <button type="button" className="menu-clear" onClick={() => onChange([])}>Clear</button>}
  </Menu>;
}

/** One choice. Give `none` to make the first row "no filter"; without it one choice is always on. */
export function OneMenu<T extends string>({ label, choices, value, onChange, none, icon }: { label: string; choices: readonly Choice<T>[]; value: T | ""; onChange: (next: T | "") => void; none?: string; icon?: ReactNode }) {
  return <Menu label={label} icon={icon} value={choices.find((choice) => choice.value === value)?.label}>{(close) => <>
    {none !== undefined && <Row choice={{ value: "", label: none }} on={!value} press={() => { onChange(""); close(); }} />}
    {choices.map((choice) => <Row key={choice.value} choice={choice} on={choice.value === value} press={() => { onChange(choice.value); close(); }} />)}
  </>}</Menu>;
}

export type Direction = "asc" | "desc";
export interface SortChoice<T extends string> { value: T; label: string; /** The way round this sort starts in. */ start: Direction }
/** What to sort by, and a button beside it that turns the order round. */
export function SortMenu<T extends string>({ choices, value, direction, onChange }: { choices: readonly SortChoice<T>[]; value: T; direction: Direction; onChange: (value: T, direction: Direction) => void }) {
  const now = choices.find((choice) => choice.value === value) ?? choices[0]!; const Icon = direction === "asc" ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  return <div className="sort-menu">
    <button type="button" className="chip sort-turn" aria-label={direction === "asc" ? "Lowest first" : "Highest first"} title={direction === "asc" ? "Lowest first" : "Highest first"} onClick={() => onChange(now.value, direction === "asc" ? "desc" : "asc")}><Icon size={17} /></button>
    <Menu label={`Sort: ${now.label}`}>{(close) => choices.map((choice) => <Row key={choice.value} choice={choice} on={choice.value === now.value} press={() => { onChange(choice.value, choice.value === now.value ? direction : choice.start); close(); }} />)}</Menu>
  </div>;
}
