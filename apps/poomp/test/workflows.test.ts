// The two workflows cannot be run here, so these tests pin down the properties
// the review asked for by reading the files: what each job may do, what the
// agent is given, and what is pinned. They are regression tests for the
// builder findings, not proof that the workflows work on GitHub.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const DIR = path.join(import.meta.dirname, "..", "..", "..", ".github", "workflows");
const builder = fs.readFileSync(path.join(DIR, "poomp-builder.yml"), "utf8");
const guard = fs.readFileSync(path.join(DIR, "poomp-guard.yml"), "utf8");
/** The file without comment lines, so a comment that mentions a word does not count. */
const code = (s: string) => s.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

/** The text of one job: from "  name:" at two spaces to the next job. */
function job(file: string, name: string): string {
  const jobs = file.slice(file.indexOf("\njobs:\n"));
  const start = jobs.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = jobs.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z_-]+:\n/);
  return code(next < 0 ? rest : rest.slice(0, next + 1));
}

test("builder regression: the thread is never loaded; the agent gets a maintainer's snapshot from the event payload", () => {
  const b = code(builder);
  // tag mode (which fetches the issue and every comment) is off
  assert.doesNotMatch(b, /^\s*track_progress:/m);
  assert.doesNotMatch(b, /^\s*label_trigger:/m);
  // the task comes from the payload of the labelled event
  const build = job(builder, "build");
  assert.match(build, /\$\{\{ github\.event\.issue\.title \}\}/);
  assert.match(build, /\$\{\{ github\.event\.issue\.body \}\}/);
  // the gate checks who wrote the issue, not only who labelled it, and fails the job
  const gate = job(builder, "gate");
  assert.match(gate, /AUTHOR_ASSOCIATION: \$\{\{ github\.event\.issue\.author_association \}\}/);
  assert.match(gate, /OWNER\|MEMBER\|COLLABORATOR\) ;;/);
  assert.match(gate, /exit 1/);
  // issue text is never interpolated into a shell script
  for (const run of b.split(/\n\s+run: /).slice(1)) assert.doesNotMatch(run.split(/\n {6}- /)[0]!, /\$\{\{ github\.event\.issue\.(title|body)/);
});

test("builder regression: the agent has no push right, no shell and no network; the job token is the real limit", () => {
  const build = job(builder, "build");
  assert.match(build, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(build, /: write/);
  assert.doesNotMatch(code(builder), /id-token/);
  assert.match(build, /github_token: \$\{\{ github\.token \}\}/);
  assert.match(build, /persist-credentials: false/);
  assert.match(build, /--allowedTools "Read,Edit,Write,Glob,Grep"/);
  assert.match(build, /--disallowedTools "Bash,WebFetch,WebSearch/);
  assert.match(build, /"Read\(\*\*\/\.env\)"/);
  assert.match(build, /"Read\(\*\*\/\.keys\/\*\*\)"/);
  assert.doesNotMatch(build, /git[^\n]* push|gh pr /);
  // proposed code runs only where there are no secrets and nothing to write with
  const verify = job(builder, "verify");
  assert.doesNotMatch(verify, /secrets\.|: write|GH_TOKEN/);
  assert.match(verify, /npm ci --ignore-scripts/);
  // the Anthropic key appears in exactly one place
  assert.equal(code(builder).split("secrets.").length - 1, 1);
});

test("builder regression: one push, to one fixed ref under refs/heads/poomp/; no merge, release or deploy anywhere", () => {
  const b = code(builder);
  const pushes = b.split("\n").filter((l) => /^\s*push /.test(l) || /git[^\n]* push /.test(l));
  assert.equal(pushes.length, 1, pushes.join("\n"));
  assert.match(pushes[0]!, /"HEAD:refs\/heads\/\$\{branch\}"$/);
  assert.match(b, /branch="poomp\/issue-\$\{ISSUE\}-\$\{RUN\}"/);
  assert.doesNotMatch(b, /gh pr merge|gh pr review|gh release|gh workflow|--force|refs\/tags/);
  assert.match(b, /gh pr create --repo "\$REPO" --draft/);
  // write access exists only in the publish job, which runs no model
  const publish = job(builder, "publish");
  assert.doesNotMatch(publish, /claude-code-action|anthropic/i);
  assert.match(publish, /pr-guard\.ts" --forbid/);
  for (const name of ["gate", "build", "verify"]) assert.doesNotMatch(job(builder, name), /: write/, name);
});

test("builder regression: it refuses to run unless the default branch requires a pull request with an approval", () => {
  const gate = job(builder, "gate");
  assert.match(gate, /rules\/branches\/\$branch/);
  assert.match(gate, /required_approving_review_count/);
  assert.match(gate, /''\|unknown\|0\|\*\[!0-9\]\*\) no /, "unknown, zero or unreadable all refuse");
  assert.match(code(builder), /build:\n(?:.*\n)*?\s+needs: gate/);
});

test("workflow regression: every action is pinned to a full commit hash, and no checkout leaves credentials behind", () => {
  for (const [name, file] of [["builder", builder], ["guard", guard]] as const) {
    const uses = [...code(file).matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((m) => m[1]!);
    assert.ok(uses.length >= 2, name);
    for (const u of uses) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${name}: ${u}`);
    const checkouts = code(file).split("actions/checkout@").length - 1;
    assert.equal(code(file).split("persist-credentials: false").length - 1, checkouts, `${name}: every checkout sets persist-credentials: false`);
  }
});

test("guard regression: runs the default branch's script on later pushes and label changes, never the pull request's code", () => {
  const g = code(guard);
  assert.match(g, /pull_request_target:\n\s+types: \[opened, synchronize, reopened, ready_for_review, labeled, unlabeled\]/);
  assert.match(g, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(g, /pull_request\.head\.sha \}\}\n\s+(path|sparse)|ref: \$\{\{ github\.event\.pull_request/);
  assert.match(g, /statuses: write/);
  const script = fs.readFileSync(path.join(import.meta.dirname, "..", "scripts", "pr-guard-apply.sh"), "utf8");
  assert.match(script, /\.filename, \(\.previous_filename \/\/ empty\)/, "both names of a rename are listed");
  assert.match(script, /GUARD_CHANGED_FILES="\$changed"/);
  assert.match(script, /-X PATCH "repos\/\$REPO\/issues\/comments\/\$existing"/, "the comment is updated on every run, not posted once");
  assert.match(script, /context=poomp\/extra-review/);
  assert.match(script, /synchronize" \]; then drop_label extra-review-done/);
});
