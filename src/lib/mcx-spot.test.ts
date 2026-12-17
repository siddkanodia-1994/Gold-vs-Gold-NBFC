import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseMcxSpotFile } from "./mcx-spot";

describe("parseMcxSpotFile", () => {
  it("reads MCX's Spot Market .xls (an HTML table)", () => {
    const text = readFileSync(path.join(__dirname, "__fixtures__/mcx-spot-goldm.xls"), "utf8");
    const { rows, warnings } = parseMcxSpotFile(text);
    expect(warnings).toEqual([]);
    expect(rows).toHaveLength(100);
    expect(rows.at(-1)).toMatchObject({ date: "2026-11-13", price: 135797, location: "AHMEDABAD" });
    // Same value as the workbook's Gold Data sheet for 06-Nov-26.
    expect(rows.find((r) => r.date === "2026-11-06")?.price).toBe(141032);
  });

  it("reads gold and silver from one CSV export and skips other commodities", () => {
    const csv = "Commodity,Unit,Location,Spot Price(Rs.),Up/Down,Date,Time\nSILVER,30 KGS,AHMEDABAD,\"1,61,000.00\",+,13 Nov 2026,16:59\nSILVERM,1 KGS,AHMEDABAD,\"1,60,000.00\",+,13 Nov 2026,16:59\nGOLDM,10 GRMS,AHMEDABAD,\"1,35,797.00\",+,13 Nov 2026,16:59";
    const { rows, skipped } = parseMcxSpotFile(csv);
    expect(skipped).toBe(1);
    expect(rows).toEqual([
      { metal: "gold", date: "2026-11-13", price: 135797, time: "16:59", location: "AHMEDABAD" },
      { metal: "silver", date: "2026-11-13", price: 160000, time: "16:59", location: "AHMEDABAD" },
    ]);
  });

  it("reads a silver-only file, keeping each date's latest time", () => {
    const csv = "Commodity,Unit,Location,Spot Price(Rs.),Up/Down,Date,Time\nSILVERM,1 KGS,AHMEDABAD,160500,+,13 Nov 2026,17:20\nSILVERM,1 KGS,AHMEDABAD,160000,+,13 Nov 2026,12:50\nSILVERM,1 KGS,AHMEDABAD,158000,-,12 Nov 2026,17:10";
    const { rows, warnings } = parseMcxSpotFile(csv);
    expect(warnings).toEqual([]);
    expect(rows.map((r) => [r.metal, r.date, r.price])).toEqual([
      ["silver", "2026-11-12", 158000],
      ["silver", "2026-11-13", 160500],
    ]);
  });

  it("explains a file it can't read", () => {
    expect(parseMcxSpotFile("hello").warnings[0]).toMatch(/header row/);
  });
});
