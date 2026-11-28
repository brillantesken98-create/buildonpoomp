"use client";

import { useMemo, useState } from "react";
import { CoinTable, type BoardRow } from "./CoinTable";
import styles from "./CoinBoard.module.css";

type Sort = "newest" | "burned" | "name";
const SORTS: { id: Sort; label: string }[] = [
  { id: "newest", label: "Newest" },
  { id: "burned", label: "Most burned" },
  { id: "name", label: "Name" },
];

/** The populated board. Sort and filter only show when there is more than one coin to sort or filter. */
export function CoinBoard({ rows }: { rows: BoardRow[] }) {
  const [sort, setSort] = useState<Sort>("newest");
  const [lockedOnly, setLockedOnly] = useState(false);
  const hasControls = rows.length > 1;

  const view = useMemo(() => {
    const kept = lockedOnly ? rows.filter((r) => r.coin.rules.locked) : rows;
    return [...kept].sort((a, b) =>
      sort === "burned" ? b.burnedTokens - a.burnedTokens
        : sort === "name" ? a.coin.name.localeCompare(b.coin.name)
          : Date.parse(b.coin.createdAt) - Date.parse(a.coin.createdAt));
  }, [rows, sort, lockedOnly]);

  return (
    <div>
      {hasControls ? (
        <div className={styles.controls}>
          <fieldset className={styles.sort}>
            <legend className={styles.legend}>Sort by</legend>
            {SORTS.map((s) => (
              <label key={s.id} className={styles.option}>
                <input type="radio" name="coin-sort" value={s.id} checked={sort === s.id} onChange={() => setSort(s.id)} />
                <span>{s.label}</span>
              </label>
            ))}
          </fieldset>
          <label className={styles.check}>
            <input type="checkbox" checked={lockedOnly} onChange={(e) => setLockedOnly(e.target.checked)} />
            <span>Locked rules only</span>
          </label>
          <p className={styles.total} role="status">{view.length} of {rows.length} coins</p>
        </div>
      ) : null}
      <CoinTable
        rows={view}
        caption="Coins launched through build on poomp"
        empty={<p>No coin here has locked its rules yet. Untick the filter to see them all.</p>}
      />
    </div>
  );
}
