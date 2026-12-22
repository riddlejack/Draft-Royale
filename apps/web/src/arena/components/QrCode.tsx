import { useMemo } from "react";
import { encodeQr } from "./qr";

export function QrCode({ text }: { text: string }) {
  const grid = useMemo(() => encodeQr(text), [text]);
  if (!grid) return null;
  const path = grid.map((row, y) => row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : "").join("")).join("");
  return <svg className="qr" viewBox={`-3 -3 ${grid.length + 6} ${grid.length + 6}`} role="img" aria-label="QR code for the invite link" shapeRendering="crispEdges"><path d={path} fill="#0a1422" /></svg>;
}
