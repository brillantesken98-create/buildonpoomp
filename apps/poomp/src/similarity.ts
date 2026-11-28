// Duplicate and near-duplicate detection against poomp's own history.

/** Lowercase, no punctuation, single spaces. Two posts that differ only in punctuation normalise the same. */
export function normalizeForCompare(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  const padded = `  ${s} `;
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/** Jaccard similarity of character trigrams, 0..1. */
export function similarity(a: string, b: string): number {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  if (na === nb) return 1;
  if (!na || !nb) return 0;
  const ta = trigrams(na);
  const tb = trigrams(nb);
  let both = 0;
  for (const t of ta) if (tb.has(t)) both++;
  return both / (ta.size + tb.size - both);
}

/** Returns the first earlier text that is the same or too close, or null. */
export function findNearDuplicate(text: string, earlier: readonly string[], threshold: number): string | null {
  for (const e of earlier) if (similarity(text, e) >= threshold) return e;
  return null;
}
