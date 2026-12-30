export interface Company {
  key: "muthoot" | "manappuram" | "iifl";
  name: string;
  short: string;
  symbol: string;
  /** This company's close in a stored history row (RawRow). */
  field: "mu" | "ma" | "ii";
  /** From DHAN's scrip master (NSE_EQ segment); null = not known yet, so no DHAN price is asked for. */
  securityId: string | null;
}

export type CompanyKey = Company["key"];

// The gold-loan NBFCs, keyed the way the price rows store them.
export const COMPANIES: readonly Company[] = [
  { key: "muthoot", name: "Muthoot Finance", short: "Muthoot", symbol: "MUTHOOTFIN", field: "mu", securityId: "23650" },
  { key: "manappuram", name: "Manappuram Finance", short: "Manappuram", symbol: "MANAPPURAM", field: "ma", securityId: "19061" },
  { key: "iifl", name: "IIFL Finance", short: "IIFL", symbol: "IIFL", field: "ii", securityId: "11809" },
];

export function companyOf(key: CompanyKey): Company {
  return COMPANIES.find((c) => c.key === key)!;
}
