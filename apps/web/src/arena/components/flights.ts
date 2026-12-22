export interface Place { left: number; top: number; width: number; height: number }
const FLIGHT_MS = 400;

/** Where something rests on the stage, whatever animation it is in the middle of. */
export function placeOf(element: HTMLElement, stage: HTMLElement): Place {
  const place = { left: 0, top: 0, width: element.offsetWidth, height: element.offsetHeight };
  for (let at: HTMLElement | null = element; at && at !== stage; at = at.offsetParent as HTMLElement | null) { place.left += at.offsetLeft - at.scrollLeft; place.top += at.offsetTop - at.scrollTop; }
  return place;
}

/** Sends a card across the screen. It is one image moved by the compositor and never touches React. */
export function fly(layer: HTMLElement, asset: string, from: Place, to: Place) {
  const image = new Image(); image.src = asset; image.alt = "";
  image.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
  layer.append(image);
  const x = to.left + to.width / 2 - from.left - from.width / 2; const y = to.top + to.height / 2 - from.top - from.height / 2; const scale = Math.min(to.width / from.width, to.height / from.height);
  const flight = image.animate([
    { transform: "translate3d(0, 0, 0) scale(1)", easing: "cubic-bezier(.2, .7, .4, 1)" },
    { transform: `translate3d(${x * 0.06}px, ${y * 0.06 - 12}px, 0) scale(1.16)`, offset: 0.24, easing: "cubic-bezier(.55, 0, .3, 1)" },
    { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` },
  ], { duration: FLIGHT_MS, fill: "both" });
  flight.onfinish = flight.oncancel = () => image.remove();
}
