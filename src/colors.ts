/** Small, dependency-free colour helpers for expression mapping. */

type RGB = [number, number, number];

const BLUE: RGB = [33, 102, 172]; // #2166ac
const WHITE: RGB = [247, 247, 247]; // #f7f7f7
const RED: RGB = [178, 24, 43]; // #b2182b
const LOW: RGB = [254, 237, 222]; // #feeede
const HIGH: RGB = [166, 54, 3]; // #a63603

function lerp(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function toHex(c: RGB): string {
  return (
    '#' +
    c
      .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Blue (negative) – white (0) – red (positive). `maxAbs` is the value mapped to full saturation. */
export function divergingColor(value: number, maxAbs: number): string {
  if (!(maxAbs > 0)) return toHex(WHITE);
  const t = Math.max(-1, Math.min(1, value / maxAbs));
  return toHex(t >= 0 ? lerp(WHITE, RED, t) : lerp(WHITE, BLUE, -t));
}

/** Light (0) to dark orange (`max`). */
export function sequentialColor(value: number, max: number): string {
  if (!(max > 0)) return toHex(LOW);
  return toHex(lerp(LOW, HIGH, clamp01(value / max)));
}

/** Node diameter in px: `min` for 0, `max` at full scale. */
export function sizeFor(value: number, scaleMax: number, min = 20, max = 44): number {
  if (!(scaleMax > 0)) return min;
  return Math.round(min + (max - min) * clamp01(Math.abs(value) / scaleMax));
}

/** Append an alpha channel to a "#rrggbb" colour. */
export function withAlpha(hex: string, alpha: number): string {
  const a = Math.round(clamp01(alpha) * 255)
    .toString(16)
    .padStart(2, '0');
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex + a : hex;
}
