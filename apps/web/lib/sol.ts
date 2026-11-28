// A lamport amount as SOL with every digit that matters, e.g. 0.02341608. No imports, so the server routes,
// the form and the tests all print amounts the same way.
export function solExact(lamports: number): string {
  const sign = lamports < 0 ? "-" : "";
  const abs = Math.abs(Math.round(lamports));
  const frac = String(abs % 1e9).padStart(9, "0").replace(/0+$/, "");
  return `${sign}${Math.floor(abs / 1e9).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
