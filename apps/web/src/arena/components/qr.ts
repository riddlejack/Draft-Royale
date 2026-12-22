/** Small QR encoder: byte mode, error level L, versions 1 to 5 (up to 106 bytes), which covers every invite link. */
const DATA = [19, 34, 55, 80, 108]; const PARITY = [7, 10, 15, 20, 26];

const EXP = new Uint8Array(512); const LOG = new Uint8Array(256);
for (let index = 0, value = 1; index < 255; index += 1) { EXP[index] = EXP[index + 255] = value; LOG[value] = index; value = value & 128 ? (value << 1) ^ 0x11d : value << 1; }
const times = (a: number, b: number) => a && b ? EXP[LOG[a]! + LOG[b]!]! : 0;

function parity(data: readonly number[], count: number) {
  let generator = [1];
  for (let index = 0; index < count; index += 1) {
    const next = Array<number>(generator.length + 1).fill(0);
    generator.forEach((term, at) => { next[at]! ^= term; next[at + 1]! ^= times(term, EXP[index]!); });
    generator = next;
  }
  const rest = [...data, ...Array<number>(count).fill(0)];
  for (let index = 0; index < data.length; index += 1) { const lead = rest[index]!; if (lead) generator.forEach((term, at) => { rest[index + at]! ^= times(term, lead); }); }
  return rest.slice(data.length);
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

/** Long runs, solid 2x2 blocks and an uneven balance make a code harder to scan. */
function penalty(grid: readonly boolean[][]) {
  const size = grid.length; let score = 0; let dark = 0;
  const line = (read: (at: number) => boolean) => { let run = 1; for (let at = 1; at <= size; at += 1) { if (at < size && read(at) === read(at - 1)) run += 1; else { if (run >= 5) score += run - 2; run = 1; } } };
  for (let a = 0; a < size; a += 1) { line((b) => grid[a]![b]!); line((b) => grid[b]![a]!); }
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    if (grid[y]![x]) dark += 1;
    if (x && y && grid[y]![x] === grid[y - 1]![x] && grid[y]![x] === grid[y]![x - 1] && grid[y]![x] === grid[y - 1]![x - 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark / size / size - .5) * 20) * 10;
}

/** Rows of modules, true for dark. Null when the text does not fit. */
export function encodeQr(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  const version = DATA.findIndex((capacity) => bytes.length + 2 <= capacity) + 1;
  if (!version) return null;
  const capacity = DATA[version - 1]!; const size = 17 + version * 4;
  const bits = [0, 1, 0, 0, ...[bytes.length, ...bytes].flatMap((byte) => Array.from({ length: 8 }, (_, bit) => byte >> (7 - bit) & 1)), 0, 0, 0, 0];
  const data = Array.from({ length: Math.min(capacity, bits.length / 8) }, (_, index) => bits.slice(index * 8, index * 8 + 8).reduce((sum, bit) => sum * 2 + bit, 0));
  for (let pad = 0; data.length < capacity; pad += 1) data.push(pad % 2 ? 0x11 : 0xec);
  const stream = [...data, ...parity(data, PARITY[version - 1]!)].flatMap((byte) => Array.from({ length: 8 }, (_, bit) => Boolean(byte >> (7 - bit) & 1)));

  const fixed = Array.from({ length: size }, () => Array<boolean | null>(size).fill(null));
  const put = (x: number, y: number, dark: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) fixed[y]![x] = dark; };
  for (const [left, top] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) for (let y = -1; y < 8; y += 1) for (let x = -1; x < 8; x += 1) {
    const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3)); put(left + x, top + y, ring !== 2 && ring !== 4);
  }
  if (version > 1) for (let y = -2; y < 3; y += 1) for (let x = -2; x < 3; x += 1) put(size - 7 + x, size - 7 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  for (let at = 8; at < size - 8; at += 1) { put(at, 6, at % 2 === 0); put(6, at, at % 2 === 0); }
  const format = (mask: number) => {
    const value = 1 << 3 | mask; let rest = value << 10;
    for (let bit = 14; bit >= 10; bit -= 1) if (rest >> bit & 1) rest ^= 0x537 << (bit - 10);
    const word = (value << 10 | rest) ^ 0x5412;
    for (let bit = 0; bit < 15; bit += 1) {
      const dark = Boolean(word >> bit & 1);
      if (bit < 6) put(8, bit, dark); else if (bit < 8) put(8, bit + 1, dark); else put(8, size - 15 + bit, dark);
      if (bit < 8) put(size - 1 - bit, 8, dark); else if (bit < 9) put(7, 8, dark); else put(14 - bit, 8, dark);
    }
    put(8, size - 8, true);
  };
  format(0);
  const free = fixed.map((row) => row.map((cell) => cell === null));
  let best: boolean[][] | null = null; let bestScore = Infinity;
  for (const [mask, flips] of MASKS.entries()) {
    format(mask);
    const grid = fixed.map((row) => row.map(Boolean)); let at = 0;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) right -= 1;
      const upward = (right + 1 & 2) === 0;
      for (let step = 0; step < size; step += 1) for (const x of [right, right - 1]) {
        const y = upward ? size - 1 - step : step;
        if (free[y]![x]) { grid[y]![x] = (stream[at] ?? false) !== flips(x, y); at += 1; }
      }
    }
    const score = penalty(grid);
    if (score < bestScore) { best = grid; bestScore = score; }
  }
  return best;
}
