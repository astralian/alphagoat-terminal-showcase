import { parseDecimal } from "./decimal.js";

export function stopIsProtectiveAtMark(
  side: "LONG" | "SHORT",
  markPrice: string,
  stopPrice: string,
): boolean {
  try {
    const mark = parseDecimal(markPrice);
    const stop = parseDecimal(stopPrice);
    if (!mark.greaterThan(0) || !stop.greaterThan(0)) return false;
    return side === "LONG" ? stop.lessThan(mark) : stop.greaterThan(mark);
  } catch {
    return false;
  }
}
