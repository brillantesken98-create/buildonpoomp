// Mentions, replies and DMs.
//
// poomp does not reply and does not DM. There is no collector that reads
// mentions and no code path from a mention to the model or to X. This function
// exists so that fact is stated in code and pinned by a test: whatever a
// mention says, the answer is "ignored".

export interface Mention {
  id: string;
  authorHandle: string;
  text: string;
}

export interface MentionOutcome {
  action: "ignored";
  reason: string;
}

export function handleMention(_mention: Mention): MentionOutcome {
  return { action: "ignored", reason: "replies are off: mentions are untrusted data and are never read by the model or answered" };
}
