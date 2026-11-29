import type { FormValues } from "@/lib/launch";

/**
 * The review's group "the fine print": what the vault enforces, what depends on our operator and what this coin is
 * not, worked out from the form as it stands. A stub for now: it draws nothing. The group itself, and the
 * `fromForm` that feeds it, arrive with the disclosure work (lib/disclosure.ts).
 */
export function FinePrintGroup(props: { values: FormValues; open: boolean }) {
  void props;
  return null;
}
