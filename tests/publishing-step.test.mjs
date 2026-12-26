// cinatra-ai/cinatra#3745 — the write step is the flow's one publishing step.
//
// `load_node` writes the reviewed fields to the Drupal site and, on the
// person's explicit request, publishes the node through `drupal_node_publish`.
// On an agent run the application refuses every call of that tool (its
// registration declares `outward`) unless the run's top-level publishing step,
// `metadata.cinatra.publishes: true`, has a person's released publish
// decision. So `load_node` declares it, with the rows the publish card shows.
// The application opens that card only after an approved artifact review
// earlier in the same run; `page_review_gate` is that review, directly in
// front of the write.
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
const REVIEW_STEP = "page_review_gate";
const SITE_WRITE_TOOLS = ["drupal_node_publish", "drupal_node_update", "drupal_node_create_draft_revision"];
const ACTION_KINDS = ["ApiNode", "AgentNode", "FlowNode", "ParallelFlowNode"];
const NO_CONNECTOR_KINDS = ["StartNode", "EndNode", "InputMessageNode", "OutputMessageNode", "BranchingNode"];
const ROWS = [
  { label: "Current title", input: "title" },
  { label: "Address", input: "address" },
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

test("the write step is the one step declared publishes: true, a top-level action node", () => {
  const publishing = topLevelIds().filter((id) => cinatraOf(parts[id]).publishes === true);
  assert.deepEqual(publishing, [WRITE_STEP]);
  assert.ok(ACTION_KINDS.includes(parts[WRITE_STEP].component_type));
  assert.equal(cinatraOf(oas).publishes, undefined, "the flow root declares no publishes");
  assert.notEqual(cinatraOf(parts[WRITE_STEP]).requiresApproval, true, "the publish card is the one approval in front of it");
});

test("the write step is the one step that names a site write tool", () => {
  for (const tool of SITE_WRITE_TOOLS) {
    const callers = topLevelIds().filter((id) => JSON.stringify(parts[id]).includes(tool));
    assert.deepEqual(callers, [WRITE_STEP], `${tool} is named by the write step only`);
  }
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
  for (const tool of SITE_WRITE_TOOLS) assert.ok(tools.includes(tool), `${tool} is listed`);
  const consumed = pkg.cinatra.consumes.map((entry) => entry.primitive);
  for (const tool of tools) assert.ok(consumed.includes(tool), `${tool} is in the package's consumes list`);
});

test("the publish card shows the current title, address when available and fields to write", () => {
  const { publishRows } = cinatraOf(parts[WRITE_STEP]);
  assert.deepEqual(publishRows, ROWS);
  const inputs = Object.fromEntries(parts[WRITE_STEP].inputs.map((input) => [input.title, input]));
  for (const row of publishRows) {
    assert.ok(!["instanceId", "nodeId"].includes(row.input), "no row reads an internal ID");
    assert.ok(has(inputs, row.input), `${row.input} is an input of the write step`);
    assert.ok(row.label.length >= 1 && row.label.length <= 60 && row.label === row.label.trim());
  }
  assert.equal(inputs.address.type, "string");
  assert.equal(inputs.address.default, "");
  const sources = oas.data_flow_connections.filter(
    (edge) => edge.destination_node.$component_ref === WRITE_STEP && edge.destination_input === "address",
  );
  assert.deepEqual(sources.map((edge) => [edge.source_node.$component_ref, edge.source_output]), [["read_node", "address"]]);
  // The list row reads a list of records; each column names a key of the record.
  const proposed = inputs.proposedFields;
  assert.equal(proposed.type, "array");
  const keys = Object.keys(proposed.json_schema.items.properties);
  for (const column of ROWS[2].columns) assert.ok(keys.includes(column.field), `${column.field} is a key of each record`);
  assert.deepEqual(carriersOf("publishRows"), [WRITE_STEP], "no other component carries publishRows");
});

test("every other step that can reach a connector declares publishes false or is read only", () => {
  for (const id of topLevelIds()) {
    if (id === WRITE_STEP) continue;
    const step = parts[id];
    if (NO_CONNECTOR_KINDS.includes(step.component_type)) continue;
    const cinatra = cinatraOf(step);
    if (cinatra.riskClass === "read_only" && !has(cinatra, "publishes")) continue;
    assert.equal(cinatra.publishes, false, `${id} declares publishes false`);
  }
  assert.equal(cinatraOf(parts.file_page).publishes, false);
  assert.equal(cinatraOf(parts.gather_page_review).publishes, false);
  assert.deepEqual(carriersOf("publishes").filter((id) => cinatraOf(parts[id]).publishes === true), [WRITE_STEP]);
});

test("an approved artifact review comes directly before the write, drawn by the application", () => {
  const into = oas.control_flow_connections.filter((edge) => edge.to_node.$component_ref === WRITE_STEP);
  assert.deepEqual(into.map((edge) => edge.from_node.$component_ref), [REVIEW_STEP]);
  const review = parts[REVIEW_STEP];
  assert.equal(review.component_type, "InputMessageNode");
  const cinatra = cinatraOf(review);
  assert.equal(cinatra.artifactReview?.targetsInput, "reviewTargets");
  assert.ok(review.inputs.some((input) => input.title === "reviewTargets"));
  for (const key of ["renderer", "inputRenderers", "gateRenderer"]) assert.ok(!has(cinatra, key), `the review declares no ${key}`);
  assert.ok(!JSON.stringify(review).includes('"x-renderer"'), "the review selects no field renderer of the pack");
  assert.ok(!has(cinatraOf(oas), "hitlScreens"), "the pack keeps no screen of its own");
});
