import { describe, expect, it } from "vitest";
import { goldLedgerPoints, shareLedgerPoints, silverLedgerPoints } from "./gold-ledger-points";
import { alignRows } from "./series";

const rows = [
  { d: "2025-10-20", g: 130000, mu: 3100, ma: 280 },
  { d: "2025-10-21", g: 131000, mu: 3120, ma: 281 }, // Diwali Muhurat
  { d: "2025-10-22", mu: 3150 }, // no gold, no Manappuram close
  { d: "2025-10-25", g: 132000, mu: 3160, ma: 283 }, // Saturday
];

describe("shareLedgerPoints", () => {
  it("takes each company's close on weekdays, skipping Muhurat, weekends and missing closes", () => {
    expect(shareLedgerPoints(rows, "muthoot")).toEqual([
      { date: "2025-10-20", value: 3100 },
      { date: "2025-10-22", value: 3150 },
    ]);
    expect(shareLedgerPoints(rows, "manappuram")).toEqual([{ date: "2025-10-20", value: 280 }]);
  });

  it("leaves the gold points as they were", () => {
    expect(goldLedgerPoints(rows)).toEqual([{ date: "2025-10-20", value: 130000 }]);
  });
});

describe("silverLedgerPoints", () => {
  const withSilver = [
    { d: "2025-10-17", s: 170000 },
    { d: "2025-10-20", g: 130000, s: 158000 },
    { d: "2025-10-21", s: 157000 }, // Diwali Muhurat
    { d: "2025-10-22", g: 131000 }, // no silver
    { d: "2025-10-25", s: 146000 }, // Saturday
  ];

  it("takes silver days from the common start, skipping Muhurat, weekends and days without silver", () => {
    expect(silverLedgerPoints(withSilver, "2025-10-20")).toEqual([{ date: "2025-10-20", value: 158000 }]);
  });

  it("doesn't add silver days to gold or to the aligned sessions", () => {
    expect(goldLedgerPoints(withSilver).map((p) => p.date)).toEqual(["2025-10-20", "2025-10-22"]);
    expect(alignRows(withSilver)).toEqual([]);
  });
});

describe("common start", () => {
  // Gold from 2009, Manappuram from 2010, Muthoot only from its 2011 listing (synthetic numbers).
  const long = [
    { d: "2009-06-01", g: 14000 },
    { d: "2010-03-01", g: 16500, ma: 30 },
    { d: "2011-05-05", g: 21800, ma: 32 },
    { d: "2011-05-06", mu: 180, ma: 33 },
    { d: "2011-05-09", g: 22100, mu: 182, ma: 34 },
  ];
  const start = alignRows(long)[0].date;

  it("starts the aligned sessions on the first day with both share closes, on the gold carried into it", () => {
    expect(start).toBe("2011-05-06");
    expect(alignRows(long)[0]).toMatchObject({ gold: 21800, goldDate: "2011-05-05" });
  });

  it("drops older gold and one company's earlier closes from the ledgers", () => {
    expect(goldLedgerPoints(long, start)).toEqual([{ date: "2011-05-09", value: 22100 }]);
    expect(shareLedgerPoints(long, "manappuram", start).map((p) => p.date)).toEqual(["2011-05-06", "2011-05-09"]);
    expect(shareLedgerPoints(long, "muthoot", start).map((p) => p.date)).toEqual(["2011-05-06", "2011-05-09"]);
  });
});
