import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser module without types
import { inkOffset } from "../web/js/inkcenter.js";

const font = (ascent: number, descent: number, cap: number) => ({ fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent, actualBoundingBoxAscent: cap });

describe("how low a font sits in its line", () => {
  it("is positive for a font that sits low, near zero for a centred one, and bounded for nonsense", () => {
    expect(inkOffset(font(108, 25, 70))).toBeCloseTo(0.065, 3);    // Segoe UI
    expect(Math.abs(inkOffset(font(93, 24, 71)))).toBeLessThan(0.02);   // Roboto
    expect(inkOffset(font(400, 0, 0))).toBe(0.12);
    expect(inkOffset({})).toBe(0);
  });
});
