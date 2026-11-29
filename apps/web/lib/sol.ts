// A lamport amount as SOL with every digit that matters, e.g. 0.02341608. No imports, so the server routes,
// the form and the tests all print amounts the same way.
export const solExact = (lamports: number): string => unitsExact(lamports, 9);

/** The same for any token: an amount in its smallest units, printed whole with every digit that matters (USDC has 6 decimals). */
export function unitsExact(units: number, decimals: number): string {
  const sign = units < 0 ? "-" : "";
  const abs = Math.abs(Math.round(units));
  const one = 10 ** decimals;
  const frac = decimals > 0 ? String(abs % one).padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${sign}${Math.floor(abs / one).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
