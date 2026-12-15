import { indexOf, own } from './data.js';
// Numeric keys sort themselves. Replay appends new string keys after all
// surviving strings, which must keep their original relative order.
export function replayKeepsOrder(a: object, b: object, old: string[], next: string[]): boolean {
  let i = 0,
    sawNew = false;
  for (const key of next) {
    if (indexOf(key) !== undefined) continue;
    if (!own(a, key)) {
      sawNew = true;
      continue;
    }
    if (sawNew) return false;
    while (i < old.length && (indexOf(old[i]!) !== undefined || !own(b, old[i]!))) i++;
    if (old[i++] !== key) return false;
  }
  return true;
}
