import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { PAGE, neighbour, pageLimit } from "../web/js/payload-chips.js";

describe("how many chips are drawn", () => {
  it("draws a page, and as many pages as the selected chip needs", () => {
    expect(PAGE).toBe(300);
    expect(pageLimit(300, -1)).toBe(300);
    expect(pageLimit(300, 299)).toBe(300);
    expect(pageLimit(300, 300)).toBe(600);
    expect(pageLimit(600, 10)).toBe(600);
  });
});

describe("where an arrow key goes", () => {
  // two rows of wrapped chips: 0 1 2 / 3 4
  const box = (left: number, top: number, width: number) => ({ left, top, width, height: 20 });
  const boxes = [box(0, 0, 40), box(44, 0, 80), box(128, 0, 40), box(0, 24, 90), box(94, 24, 40)];

  it("follows the reading order sideways and stops at the ends", () => {
    expect(neighbour(boxes, 2, "ArrowRight")).toBe(3);
    expect(neighbour(boxes, 3, "ArrowLeft")).toBe(2);
    expect(neighbour(boxes, 0, "ArrowLeft")).toBeNull();
    expect(neighbour(boxes, 4, "ArrowRight")).toBeNull();
  });

  it("takes the nearest chip of the next row up or down", () => {
    expect(neighbour(boxes, 0, "ArrowDown")).toBe(3);
    expect(neighbour(boxes, 2, "ArrowDown")).toBe(4);
    expect(neighbour(boxes, 4, "ArrowUp")).toBe(1);
    expect(neighbour(boxes, 1, "ArrowUp")).toBeNull();
    expect(neighbour(boxes, 3, "ArrowDown")).toBeNull();
  });

  it("does nothing without a selected chip", () => {
    expect(neighbour(boxes, -1, "ArrowRight")).toBeNull();
  });
});
