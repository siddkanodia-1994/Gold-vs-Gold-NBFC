import { describe, expect, it } from "vitest";
import { nextQuarterLabel, projectFyAverage, tradingDaysAfter, yearAgoQuarterLabel } from "./projection";

describe("quarter labels", () => {
  it("steps to the next quarter and back a year", () => {
    expect(nextQuarterLabel("Q3 FY 2027")).toBe("Q4 FY 2027");
    expect(nextQuarterLabel("Q4 FY 2027")).toBe("Q1 FY 2028");
    expect(nextQuarterLabel(undefined)).toBeNull();
    expect(yearAgoQuarterLabel("Q4 FY 2027")).toBe("Q4 FY 2026");
  });
});

describe("tradingDaysAfter", () => {
  it("skips weekends and NSE holidays, excluding the start day", () => {
    // Thu 24 Dec 2026 → Mon 28 Dec: Christmas, then the weekend.
    expect(tradingDaysAfter("2026-12-24", "2026-12-28")).toBe(1);
    expect(tradingDaysAfter("2026-12-28", "2026-12-28")).toBe(0);
  });
});

describe("projectFyAverage", () => {
  it("weights the average so far and the latest price by days", () => {
    const left = tradingDaysAfter("2026-12-15", "2027-03-31");
    const p = projectFyAverage({ value: 100, days: 180 }, 200, "2026-12-15", 2027)!;
    expect(p.remainingDays).toBe(left);
    expect(p.value).toBeCloseTo((100 * 180 + 200 * left) / (180 + left), 9);
  });

  it("is the recorded average once the year is over, and null without data", () => {
    expect(projectFyAverage({ value: 100, days: 240 }, 200, "2027-03-31", 2027)?.value).toBe(100);
    expect(projectFyAverage({ value: null, days: 0 }, 200, "2026-12-15", 2027)).toBeNull();
    expect(projectFyAverage({ value: 100, days: 10 }, null, "2026-12-15", 2027)).toBeNull();
  });
});
