import { describe, expect, it } from "vitest";
import { fitAxis } from "./charts";

describe("fitAxis", () => {
  it("fits a linear axis tightly to the data, with round ticks inside it", () => {
    const a = fitAxis([1200, 2549.6, 4120], false)!;
    expect(a.domain[0]).toBeCloseTo(1200 - 2920 * 0.04);
    expect(a.domain[1]).toBeCloseTo(4120 + 2920 * 0.04);
    expect(a.ticks).toEqual([1500, 2000, 2500, 3000, 3500, 4000]);
  });

  it("puts a log axis on 1 / 2 / 5 steps inside a tight range", () => {
    const a = fitAxis([100, 2350], true)!;
    expect(a.domain[0]).toBeCloseTo(100 / 1.05);
    expect(a.domain[1]).toBeCloseTo(2350 * 1.05);
    expect(a.ticks).toEqual([100, 200, 500, 1000, 2000]);
  });

  it("drops values a log axis can't draw", () => {
    expect(fitAxis([-5, 0, 120, 180], true)!.domain[0]).toBeGreaterThan(0);
    expect(fitAxis([-5, 0], true)).toBeNull();
  });
});
