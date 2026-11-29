import s from "./home.module.css";

/**
 * Holds the coin grid's place while <CoinShowcase /> (components/coin-showcase) reads the board: empty dashed slots,
 * as many as fit, at the same size. It shows no coin, because it has none to show.
 */
export function CoinShowcaseSlot() {
  return (
    <section className={s.slot} aria-label="Coins launched here" aria-busy="true">
      <div className={s.slotGrid} aria-hidden="true">
        {Array.from({ length: 60 }, (_, i) => <span key={i} className={s.slotTile} />)}
      </div>
      <p className="sr-only">Loading the coins.</p>
    </section>
  );
}
