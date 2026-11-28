// Guard for poomp's pull requests. Reads changed file paths on stdin (one per
// line, or NUL-separated) and sorts them into three piles:
//
//   forbidden  paths poomp may never change. The builder workflow refuses to
//              publish a patch that touches one (exit code 2 with --forbid).
//   flagged    paths that need a second, careful human: anything that can move
//              funds, deploy, run at install time, change CI, or change what
//              poomp himself is allowed to say.
//   (nothing)  ordinary files.
//
// It only reports. Nothing is merged, deployed or closed by automation.
//
// Feed it BOTH names of a renamed file, or moving a file out of a sensitive
// directory hides it:
//   gh api "repos/$REPO/pulls/$PR/files" --paginate --jq '.[] | .filename, (.previous_filename // empty)' \
//     | GUARD_CHANGED_FILES=<pull request changed_files> node apps/poomp/scripts/pr-guard.ts

import fs from "node:fs";

/** GitHub's "list pull request files" stops at 3000 files; past that the list is incomplete. */
export const FILE_LIST_CAP = 3000;

const FORBIDDEN: { why: string; re: RegExp }[] = [
  { why: "CI workflow or repository automation", re: /^\.github\// },
  { why: "keys or secrets", re: /(^|\/)\.keys(\/|$)|(^|\/)\.env(\.|$)|\.(pem|key|p12|pfx)$|(^|\/)id\.json$|keypair[^/]*\.json$/i },
  { why: "agent configuration", re: /(^|\/)\.claude\/|(^|\/)CLAUDE\.md$|(^|\/)AGENTS\.md$|(^|\/)\.mcp\.json$/ },
  { why: "git hooks, submodules or attributes", re: /(^|\/)\.husky\/|(^|\/)\.gitmodules$|(^|\/)\.gitattributes$|(^|\/)\.githooks\// },
];

const SENSITIVE: { why: string; re: RegExp }[] = [
  { why: "on-chain program", re: /^programs\// },
  { why: "deploy configuration", re: /(^|\/)(render\.ya?ml|Anchor\.toml|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|vercel\.json|netlify\.toml|Procfile|fly\.toml)$/ },
  { why: "dependency manifest or lockfile (a new dependency or install script runs with the service's secrets)", re: /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|Cargo\.toml|Cargo\.lock|rust-toolchain(\.toml)?)$/ },
  { why: "deploy or operations script", re: /(^|\/)scripts\// },
  { why: "code that signs or sends transactions", re: /^apps\/keeper\/|^packages\/sdk\// },
  { why: "database schema", re: /^packages\/db\// },
  { why: "the public site and the transactions users sign", re: /^apps\/web\// },
  { why: "poomp's own rules, checks, prompts, credentials handling or tests", re: /^apps\/poomp\// },
];

export interface Flag {
  file: string;
  why: string;
  forbidden: boolean;
}

export function sensitiveFiles(files: readonly string[], changedFiles: number | null = null): Flag[] {
  const out: Flag[] = [];
  const seen = new Set<string>();
  if (changedFiles !== null && (!Number.isFinite(changedFiles) || changedFiles >= FILE_LIST_CAP)) {
    out.push({ file: `(${changedFiles} files changed)`, why: `too many files: GitHub lists at most ${FILE_LIST_CAP}, so some changes are not shown here`, forbidden: false });
  }
  for (const raw of files) {
    const file = raw.trim().replace(/^\.\//, "");
    if (!file || seen.has(file)) continue;
    seen.add(file);
    // A path that tries to climb out of the repository is suspicious by itself.
    if (file.includes("..") || file.startsWith("/")) {
      out.push({ file, why: "unusual path", forbidden: true });
      continue;
    }
    const no = FORBIDDEN.find((s) => s.re.test(file));
    if (no) {
      out.push({ file, why: no.why, forbidden: true });
      continue;
    }
    const hit = SENSITIVE.find((s) => s.re.test(file));
    if (hit) out.push({ file, why: hit.why, forbidden: false });
  }
  return out;
}

/** One markdown line per flag. File names come from a pull request: printed as data, nothing interpolated. */
export function reportLines(flags: readonly Flag[]): string[] {
  return flags.map((f) => `- \`${f.file.replace(/[`\r\n\u0000-\u001F\u007F]/g, "").slice(0, 200)}\` (${f.forbidden ? "NOT ALLOWED: " : ""}${f.why})`);
}

if (import.meta.main) {
  const countRaw = process.env.GUARD_CHANGED_FILES;
  const count = countRaw === undefined || countRaw === "" ? null : Number(countRaw);
  const flags = sensitiveFiles(fs.readFileSync(0, "utf8").split(/[\n\u0000]/), count);
  const forbidden = flags.filter((f) => f.forbidden);
  const lines = reportLines(flags);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `flagged=${flags.length > 0}\ncount=${flags.length}\nforbidden=${forbidden.length}\n`);
  }
  if (process.env.GUARD_REPORT) fs.writeFileSync(process.env.GUARD_REPORT, lines.join("\n"));
  console.log(flags.length > 0 ? `needs extra review:\n${lines.join("\n")}` : "no sensitive paths touched");
  if (process.argv.includes("--forbid") && forbidden.length > 0) {
    console.error(`refusing: ${forbidden.length} path(s) poomp may never change`);
    process.exitCode = 2;
  }
}
