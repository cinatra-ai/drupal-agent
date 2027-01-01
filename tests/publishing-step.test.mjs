// cinatra-ai/cinatra#3745 and #7458 — the flow's two publishing steps.
//
// `load_node` writes the reviewed fields to the Drupal site. `publish_page`
// publishes the page through `drupal_node_publish`, on the person's explicit
// request. On an agent run the application refuses every call of that tool
// (its registration declares `outward`) unless the top-level step that makes
// it, `metadata.cinatra.publishes: true`, has a person's released publish
// decision. So both steps declare it, with the rows the publish card shows.
// The application opens that card only after an approved artifact review
// earlier in the same run; `page_review_gate` is that review, and only a
// branch stands between it and each of the two steps.
//
// These cases restate the readers' rules over this flow: the application's
// compiler (cinatra-ai/cinatra, packages/agents/src/oas-compiler.ts,
// `collectPublishingSteps` and `collectPublishRows`) and the pack check
// (cinatra-ai/ci, scripts/agent-publish-gate.mjs). They run neither reader.
//
// Zero-dependency; runs on plain node:test via tests/run.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(path.join(root, "cinatra", "oas.json"), "utf8"));
const parts = oas.$referenced_components;

const WRITE_STEP = "load_node";
const PUBLISH_STEP = "publish_page";
const PUBLISHING = [PUBLISH_STEP, WRITE_STEP];
const REVIEW_STEP = "page_review_gate";
const EDIT_TOOLS = ["drupal_node_update", "drupal_node_create_draft_revision"];
const ACTION_KINDS = ["ApiNode", "AgentNode", "FlowNode", "ParallelFlowNode"];
const NO_CONNECTOR_KINDS = ["StartNode", "EndNode", "InputMessageNode", "OutputMessageNode", "BranchingNode"];
const ROWS = [
  { label: "Drupal site", input: "instanceId" },
  { label: "Node", input: "nodeId" },
  { kind: "artifacts", label: "Page", input: "reviewedPage" },
  {
    kind: "list",
    label: "Fields to write",
    input: "proposedFields",
    columns: [
      { label: "Field", field: "field" },
      { label: "New value", field: "value" },
    ],
  },
];

const cinatraOf = (component) => component?.metadata?.cinatra ?? {};
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const topLevelIds = () => oas.nodes.map((entry) => entry.$component_ref);

/** Every object in the flow that carries `key` under `metadata.cinatra`. */
function carriersOf(key) {
  const found = [];
  const stack = [["(root)", oas]];
  while (stack.length > 0) {
    const [name, value] = stack.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) stack.push([name, item]);
      continue;
    }
    if (has(cinatraOf(value), key)) found.push(value.id ?? name);
    for (const [childKey, child] of Object.entries(value)) stack.push([childKey, child]);
  }
  return found.sort();
}

test("the edit and the publication are the two steps declared publishes: true, top-level action nodes", () => {
  const publishing = topLevelIds().filter((id) => cinatraOf(parts[id]).publishes === true);
  assert.deepEqual(publishing, PUBLISHING);
  for (const id of PUBLISHING) assert.ok(ACTION_KINDS.includes(parts[id].component_type));
  assert.equal(cinatraOf(oas).publishes, undefined, "the flow root declares no publishes");
  for (const id of PUBLISHING) assert.notEqual(cinatraOf(parts[id]).requiresApproval, true, "the publish card is the one approval in front of it");
});

test("each tool that writes to the site is named by one step", () => {
  const callers = (tool) => topLevelIds().filter((id) => JSON.stringify(parts[id]).includes(tool));
  for (const tool of EDIT_TOOLS) assert.deepEqual(callers(tool), [WRITE_STEP], `${tool} is named by the edit step only`);
  assert.deepEqual(callers("drupal_node_publish"), [PUBLISH_STEP]);
  assert.equal(parts[PUBLISH_STEP].data.tool, "drupal_node_publish", "a fixed call, no model step");
});

// The application uses the person's release only for a tool the step lists, and
// offers the step's model no other tool. So the list holds each Drupal tool the
// step's instructions name, and nothing else.
test("the write step lists exactly the tools its instructions name", () => {
  const { tools } = cinatraOf(parts[WRITE_STEP]);
  assert.ok(Array.isArray(tools), "the write step declares metadata.cinatra.tools");
  assert.equal(new Set(tools).size, tools.length, "no tool is listed twice");
  const named = new Set(JSON.stringify(parts[WRITE_STEP].data).match(/\bdrupal_node_[a-z_]+/g));
  assert.deepEqual([...tools].sort(), [...named].sort());
  for (const tool of EDIT_TOOLS) assert.ok(tools.includes(tool), `${tool} is listed`);
  const consumed = pkg.cinatra.consumes.map((entry) => entry.primitive);
  for (const tool of [...tools, "drupal_node_publish", "drupal_node_read_for_edit"]) assert.ok(consumed.includes(tool), `${tool} is in the package's consumes list`);
});

test("the publish card shows the site, the node, the reviewed page and the fields to write", () => {
  assert.deepEqual(cinatraOf(parts[WRITE_STEP]).publishRows, ROWS);
  const inputs = Object.fromEntries(parts[WRITE_STEP].inputs.map((input) => [input.title, input]));
  for (const row of ROWS) {
    assert.ok(has(inputs, row.input), `${row.input} is an input of the write step`);
    assert.ok(row.label.length >= 1 && row.label.length <= 60 && row.label === row.label.trim());
  }
  // The item row reads a list of items with their revisions, the form that the step gets from the projection step.
  const given = parts.gather_page_review.outputs.find((output) => output.title === "reviewedPage");
  assert.equal(inputs.reviewedPage.type, "array");
  assert.deepEqual(inputs.reviewedPage.json_schema, given.json_schema);
  // The list row reads a list of records; each column names a key of the record.
  // It stays beside the item: the page snapshot of an edit does not yet show
  // every value that is sent.
  const proposed = inputs.proposedFields;
  assert.equal(proposed.type, "array");
  const keys = Object.keys(proposed.json_schema.items.properties);
  for (const column of ROWS[3].columns) assert.ok(keys.includes(column.field), `${column.field} is a key of each record`);
  assert.deepEqual(cinatraOf(parts[PUBLISH_STEP]).publishRows, [...ROWS.slice(0, 2), { kind: "artifacts", label: "Page", input: "reviewedPage" }], "a publication shows the site, the node and the reviewed page");
  for (const row of cinatraOf(parts[PUBLISH_STEP]).publishRows) assert.ok(parts[PUBLISH_STEP].inputs.some((input) => input.title === row.input));
  assert.deepEqual(carriersOf("publishRows"), [WRITE_STEP, PUBLISH_STEP].sort(), "no other component carries publishRows");
});

// A card and its call have one value only when both take it from the same input
// (cinatra-ai/cinatra#7458). Here the item is for the card; the fields to write
// stay the values that the step sends to the site.
test("the write step is handed the item of its card, and writes nothing of it", () => {
  const { data } = parts[WRITE_STEP];
  assert.ok(data.user.includes("\n- reviewedPage: {{ reviewedPage | tojson }}\n"), "the call of the step hands the item on");
  assert.ok(data.user.includes("\n- proposedFields: {{ proposedFields }}\n"), "the fields to write stay in the call");
  assert.ok(data.system.includes("It is there for the card only: put nothing of reviewedPage into a field."));
});

// The card shows the item that the flow filed for this run. So no way leads to
// the write step that leaves out the filing, the projection or the review.
test("the item of the write step's card is filled on every way to that step", () => {
  const into = oas.data_flow_connections.filter((edge) => edge.destination_node.$component_ref === WRITE_STEP && edge.destination_input === "reviewedPage");
  assert.deepEqual(into.map((edge) => `${edge.source_node.$component_ref}.${edge.source_output}`), ["gather_page_review.reviewedPage"]);
  const reached = (without) => {
    const seen = new Set();
    const open = [oas.start_node.$component_ref];
    while (open.length > 0) {
      const at = open.pop();
      if (seen.has(at) || at === without) continue;
      seen.add(at);
      open.push(...oas.control_flow_connections.filter((edge) => edge.from_node.$component_ref === at).map((edge) => edge.to_node.$component_ref));
    }
    return seen;
  };
  assert.ok(reached(undefined).has(WRITE_STEP));
  for (const step of ["file_page", "gather_page_review", REVIEW_STEP]) {
    assert.ok(!reached(step).has(WRITE_STEP), `no way to ${WRITE_STEP} leaves out ${step}`);
  }
});

test("every other step that can reach a connector declares publishes false or is read only", () => {
  for (const id of topLevelIds()) {
    if (PUBLISHING.includes(id)) continue;
    const step = parts[id];
    if (NO_CONNECTOR_KINDS.includes(step.component_type)) continue;
    const cinatra = cinatraOf(step);
    if (cinatra.riskClass === "read_only" && !has(cinatra, "publishes")) continue;
    assert.equal(cinatra.publishes, false, `${id} declares publishes false`);
  }
  assert.equal(cinatraOf(parts.file_page).publishes, false);
  assert.equal(cinatraOf(parts.gather_page_review).publishes, false);
  assert.deepEqual(carriersOf("publishes").filter((id) => cinatraOf(parts[id]).publishes === true), [WRITE_STEP, PUBLISH_STEP].sort());
});

test("an approved artifact review comes before both steps, drawn by the application", () => {
  const before = (id) => oas.control_flow_connections.filter((edge) => edge.to_node.$component_ref === id).map((edge) => edge.from_node.$component_ref);
  for (const id of PUBLISHING) assert.deepEqual(before(id), ["reviewed_branch"]);
  assert.deepEqual(before("reviewed_branch"), [REVIEW_STEP]);
  const review = parts[REVIEW_STEP];
  assert.equal(review.component_type, "InputMessageNode");
  const cinatra = cinatraOf(review);
  assert.equal(cinatra.artifactReview?.targetsInput, "reviewTargets");
  assert.ok(review.inputs.some((input) => input.title === "reviewTargets"));
  for (const key of ["renderer", "inputRenderers", "gateRenderer"]) assert.ok(!has(cinatra, key), `the review declares no ${key}`);
  assert.ok(!JSON.stringify(review).includes('"x-renderer"'), "the review selects no field renderer of the pack");
  assert.ok(!has(cinatraOf(oas), "hitlScreens"), "the pack keeps no screen of its own");
});
