// Copy for launch links: a link that opens the launch form already filled in with a set of rules.
// One file per package under lib/copy/. Each exports its strings and `ALL`, the list of every sentence the file can
// print (a function is called on sample values). test/copy-rules.test.ts walks every file here and holds each line to
// the house rules: no dashes, no banned words, no price talk, no advice.
// Voice: labels, facts and warnings are exact and spelled right. Only poomp's note is his handwriting.

export const LINKS = {
  /** Above the first question when the form was filled in by a link. */
  notice: "A link filled in this form. Read every step before you sign. A link can never set a wallet.",
  /** The link was longer than the form reads. Nothing in it was used. */
  tooLong: "This link is too long to read. The form starts empty.",
  /** The link names a version this form does not know. Nothing in it was used. */
  unreadable: "This link is not one this form can read. The form starts empty.",
  /** The review's first row, only when the form came from a link. */
  reviewLabel: "Started from a link",
  reviewValue: "Yes. Check every row below.",
  /** The review's row that holds the copy control. */
  rowLabel: "Launch link",
  copy: "copy launch link",
  /** The same control after a launch that the network confirmed. */
  copyRules: "copy a link to these rules",
  copied: "copied",
  copyFailed: "copy failed",
  /** Read out by a screen reader after a press. */
  copiedSaid: "Launch link copied to the clipboard.",
  copyFailedSaid: "Could not copy the launch link. Nothing was copied.",
  helpLabel: "the launch link",
  help: "A link that opens this form with the same rules. It carries no wallet, no picture and no key.",
  /** The coin pop-up's rules tab. */
  fromCoin: "launch with these rules",
  fromCoinNote: "Copies the rules only. Never the name, the ticker or the picture.",
  /** Under a team row whose share came from a link: the wallet is always typed by hand. */
  teamBlank: "The link set the share. Type the wallet yourself.",
  /** The splitter's own button, where a page shows a splitter outside the form. */
  splitGo: "launch with this split",
  /** poomp's scribble while a linked form is on its first step. Decoration: lowercase, in the hand class, aria-hidden. */
  note: "same recipe, ur own cake",
} as const;

export const ALL: string[] = Object.values(LINKS);
