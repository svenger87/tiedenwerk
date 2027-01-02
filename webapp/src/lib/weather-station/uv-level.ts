export type UvLevel = "low" | "moderate" | "high" | "veryHigh" | "extreme";

/** The World Health Organization's bands; they are named for whole numbers, so 2.6 is a 3. */
export function uvLevel(index: number): UvLevel {
  const uv = Math.round(index);
  return uv <= 2 ? "low" : uv <= 5 ? "moderate" : uv <= 7 ? "high" : uv <= 10 ? "veryHigh" : "extreme";
}
