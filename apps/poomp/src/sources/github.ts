// GitHub collector: merged pull requests, published releases and commits on
// the default branch, read with the REST API. Read-only. The token only needs
// read access to the repository's contents, pull requests and metadata.
//
// WHO WROTE THE TEXT matters. A pull request's title and body are written by
// its author, who may be an outside contributor and who can edit both after a
// maintainer merged. So each event records `trusted`:
//   pull request  author_association is OWNER, MEMBER or COLLABORATOR, and the
//                 pull request was not touched again after the merge
//   release       true (publishing a release needs write access)
//   commit        false (a squash merge carries the contributor's words)
// For an untrusted event the body is dropped and only the title is kept, as a
// claim. Auto mode never posts on untrusted events without a human (scheduler.ts),
// and the fact checker is never shown a body at all (brain.ts).

import { safeUrl, sanitizeText } from "../sanitize.ts";
import type { Event } from "../types.ts";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface GithubOptions {
  repo: string; // "owner/repo"
  token: string | null;
  branch: string | null;
  since: Date;
  fetch?: FetchLike;
}

const API = "https://api.github.com";
const MAINTAINER = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
/** GitHub bumps updated_at for the merge itself and the branch deletion that follows. */
const POST_MERGE_GRACE_MS = 2 * 60_000;

/** Keeps the URL only when it is exactly the one this event must have. */
function exactUrl(got: unknown, want: string): string | null {
  return safeUrl(got, ["github.com"]) !== null && String(got).toLowerCase() === want.toLowerCase() ? want : null;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

async function get(o: GithubOptions, path: string): Promise<unknown> {
  const f = o.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "poomp-collector",
  };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  const res = await f(`${API}${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  // The status is enough to debug with; the response body and the token are never logged.
  if (!res.ok) throw new Error(`GitHub GET ${path.split("?")[0]} returned ${res.status}`);
  return res.json();
}

export async function collectGithub(o: GithubOptions): Promise<Event[]> {
  const web = `https://github.com/${o.repo}`;
  const events: Event[] = [];
  const branch = o.branch ?? String(obj(await get(o, `/repos/${o.repo}`)).default_branch ?? "main");
  const sinceMs = o.since.getTime();

  for (const pr of arr(await get(o, `/repos/${o.repo}/pulls?state=closed&base=${encodeURIComponent(branch)}&sort=updated&direction=desc&per_page=30`))) {
    const mergedAt = typeof pr.merged_at === "string" ? new Date(pr.merged_at) : null;
    if (!mergedAt || mergedAt.getTime() < sinceMs) continue;
    const updatedAt = typeof pr.updated_at === "string" ? new Date(pr.updated_at).getTime() : Number.NaN;
    // No updated_at, or a change after the merge: the text may not be what the maintainer read.
    const editedAfterMerge = !(updatedAt <= mergedAt.getTime() + POST_MERGE_GRACE_MS);
    const maintainer = MAINTAINER.has(String(pr.author_association ?? ""));
    const trusted = maintainer && !editedAfterMerge;
    events.push({
      id: `github:pr:${o.repo}#${Number(pr.number)}`,
      source: "github",
      kind: "pr_merged",
      title: sanitizeText(pr.title, { maxLength: 200 }),
      body: trusted ? sanitizeText(pr.body, { maxLength: 600 }) : "",
      url: exactUrl(pr.html_url, `${web}/pull/${Number(pr.number)}`),
      occurredAt: mergedAt,
      data: {
        number: Number(pr.number),
        author: sanitizeText(obj(pr.user).login, { maxLength: 40 }),
        merged: true,
        trusted,
        text_written_by: maintainer ? (editedAfterMerge ? "a maintainer, but changed after the merge" : "a maintainer") : "an outside contributor",
      },
    });
  }

  for (const rel of arr(await get(o, `/repos/${o.repo}/releases?per_page=10`))) {
    if (rel.draft === true || typeof rel.published_at !== "string") continue;
    const at = new Date(rel.published_at);
    if (at.getTime() < sinceMs) continue;
    events.push({
      id: `github:release:${o.repo}:${Number(rel.id)}`,
      source: "github",
      kind: "release",
      title: sanitizeText(`${String(rel.tag_name ?? "")} ${String(rel.name ?? "")}`, { maxLength: 200 }),
      body: sanitizeText(rel.body, { maxLength: 600 }),
      url: exactUrl(rel.html_url, `${web}/releases/tag/${encodeURIComponent(String(rel.tag_name ?? ""))}`),
      occurredAt: at,
      data: { tag: sanitizeText(rel.tag_name, { maxLength: 60 }), prerelease: rel.prerelease === true, trusted: true, text_written_by: "a maintainer" },
    });
  }

  for (const c of arr(await get(o, `/repos/${o.repo}/commits?sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(o.since.toISOString())}&per_page=30`))) {
    const commit = obj(c.commit);
    const message = String(commit.message ?? "");
    // Merge commits repeat what the pull request event already says.
    if (arr(c.parents).length > 1 || /^Merge (pull request|branch) /.test(message)) continue;
    const [first = ""] = message.split("\n");
    const sha = String(c.sha ?? "");
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    events.push({
      id: `github:commit:${o.repo}@${sha}`,
      source: "github",
      kind: "commit",
      title: sanitizeText(first, { maxLength: 200 }),
      body: "", // commit bodies are never used: after a squash merge they are the contributor's words
      url: exactUrl(c.html_url, `${web}/commit/${sha}`),
      occurredAt: new Date(String(obj(commit.committer).date ?? obj(commit.author).date ?? new Date().toISOString())),
      data: { sha: sha.slice(0, 7), trusted: false, text_written_by: "unknown (a commit message; may be a contributor's words)" },
    });
  }

  return events.filter((e) => e.title.length > 0 && !Number.isNaN(e.occurredAt.getTime()));
}
