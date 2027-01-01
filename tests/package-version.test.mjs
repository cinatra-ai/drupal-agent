import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// An installed Cinatra host keeps one stored template per package, marked with its version,
// and a registry manifest per published version. At boot it skips the import of a template
// whose version it already holds, unless the template's lifecycle projection drifted from the
// manifest or the boot repaired a missing install record (both re-import at the same version).
// When the lifecycle projection matches, a missing record whose repair is refused or fails is
// still skipped; when it drifted, the template is imported again before a repair of a missing
// record is tried. So a change to the flow or to the declared tools that keeps the old version
// is not re-imported by an install whose lifecycle projection matches and whose install record
// is live: the old manifest then rejects the new tool as undeclared, or the old flow keeps
// running.
// The check of the write step's outcome arrived after 0.1.4 (first as the settle_outcome tool
// module, since cinatra#5107 as the flow's own steps outcome_check_wrap, outcome_check and
// outcome_branch), so the version that carries it is at least 0.1.5. A version below 0.1.5
// would hide it from each such install that already holds 0.1.4. The move from the tool module
// to flow steps kept the version: an install that already holds this version keeps the flow it
// stored until the version moves.
const SETTLE_OUTCOME_FIRST_VERSION = [0, 1, 5];

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const flow = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));

function parse(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  assert.ok(match, `package version ${JSON.stringify(version)} is a plain major.minor.patch version`);
  return match.slice(1).map(Number);
}

function atLeast(version, floor) {
  for (let i = 0; i < 3; i += 1) {
    if (version[i] !== floor[i]) return version[i] > floor[i];
  }
  return true;
}

test("the package version carries the outcome check and its flow steps", () => {
  const steps = (flow.nodes ?? []).map((n) => n.$component_ref);
  assert.equal(pkg.cinatra?.tools, undefined, "package.json declares no tool module");
  for (const id of ["outcome_check_wrap", "outcome_check", "outcome_branch"]) {
    assert.ok(steps.includes(id), `the flow carries the step ${id}`);
  }
  assert.ok(
    atLeast(parse(pkg.version), SETTLE_OUTCOME_FIRST_VERSION),
    `version ${pkg.version} is below ${SETTLE_OUTCOME_FIRST_VERSION.join(".")}, the first version that carries the outcome check`,
  );
});

// The card of the edit shows the reviewed page since the version after 0.1.12
// (cinatra-ai/cinatra#7458). An install that holds 0.1.12 keeps its old card
// unless the version moves.
const PAGE_ON_THE_EDIT_CARD_FIRST_VERSION = [0, 1, 13];

test("the package version carries the reviewed page on the card of the edit", () => {
  const rows = flow.$referenced_components.load_node.metadata.cinatra.publishRows;
  assert.ok(rows.some((row) => row.kind === "artifacts"), "the card of the edit has an item row");
  assert.ok(
    atLeast(parse(pkg.version), PAGE_ON_THE_EDIT_CARD_FIRST_VERSION),
    `version ${pkg.version} is below ${PAGE_ON_THE_EDIT_CARD_FIRST_VERSION.join(".")}, the first version that carries the page on the card`,
  );
});

test("the version parser refuses a version that is not major.minor.patch", () => {
  assert.throws(() => parse("0.1"), /plain major\.minor\.patch/);
  assert.throws(() => parse("0.1.5-rc.1"), /plain major\.minor\.patch/);
  assert.equal(atLeast([0, 1, 4], SETTLE_OUTCOME_FIRST_VERSION), false);
  assert.equal(atLeast([0, 1, 5], SETTLE_OUTCOME_FIRST_VERSION), true);
  assert.equal(atLeast([0, 2, 0], SETTLE_OUTCOME_FIRST_VERSION), true);
  assert.equal(atLeast([1, 0, 0], SETTLE_OUTCOME_FIRST_VERSION), true);
});
