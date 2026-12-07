/** BigInt minor units (D-058): arithmetic stays in BigInt, numbers are for display only. */

export function displayMinor(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError("amount is too large to display");
  return n;
}

/** Non-negative division, rounded half up. */
export function divideRounded(numerator: bigint, denominator: bigint): bigint {
  if (numerator < BigInt(0) || denominator <= BigInt(0)) throw new RangeError("divideRounded needs a non-negative numerator and a positive denominator");
  return (numerator * BigInt(2) + denominator) / (denominator * BigInt(2));
}

/** Splits a non-negative amount by weight with the largest-remainder method: the parts add up exactly. */
export function allocateBig(amount: bigint, weights: readonly bigint[]): bigint[] {
  const zero = BigInt(0);
  if (amount < zero || weights.some((w) => w < zero)) throw new RangeError("allocateBig needs non-negative values");
  const total = weights.reduce((a, b) => a + b, zero);
  if (total === zero) throw new RangeError("weights must not all be zero");
  const parts = weights.map((w) => (amount * w) / total);
  let left = amount - parts.reduce((a, b) => a + b, zero);
  const order = weights.map((w, index) => ({ index, rest: (amount * w) % total })).sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
  for (const { index } of order) {
    if (left === zero) break;
    parts[index] = parts[index]! + BigInt(1);
    left -= BigInt(1);
  }
  return parts;
}
