import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(path.join(root, "cinatra", "oas.json"), "utf8"));
const parts = oas.$referenced_components;

const writes = {
  update_page: ["drupal_node_update", "fieldsJson"],
  change_public_page: ["drupal_node_publish", "fieldsJson", "expectedBindingJson"],
  publish_page: ["drupal_node_publish"],
};
const REVIEW_STEP = "page_review_gate";
const NO_CONNECTOR_KINDS = ["StartNode", "EndNode", "InputMessageNode", "OutputMessageNode", "BranchingNode"];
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

test("only fixed writes use a release and the card has no extra rows", () => {
  assert.deepEqual(topLevelIds().filter(id => cinatraOf(parts[id]).publishes), Object.keys(writes));
  assert.deepEqual(carriersOf("publishRows"), []);
  assert.equal(cinatraOf(oas).publishes, undefined);
  assert.deepEqual(topLevelIds().filter(id => parts[id].data?.system || parts[id].url?.includes("/api/llm-bridge")),
    ["read_node", "compose_change"]);
  assert.deepEqual(pkg.cinatra.consumes.map(c => c.primitive).sort(),
    ["drupal_node_get", "drupal_node_read_for_edit", ...new Set(Object.values(writes).map(([tool]) => tool))].sort());
});

for (const [id, [tool, ...extra]] of Object.entries(writes)) {
  test(id + " sends only the checked arguments", () => {
    const node = parts[id];
    assert.deepEqual(topLevelIds().filter(key => JSON.stringify(parts[key]).includes(tool)),
      Object.keys(writes).filter(key => writes[key][0] === tool));
    assert.equal(node.component_type, "ApiNode");
    assert.equal(node.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
    assert.equal(node.http_method, "POST");
    const { description: _description, ...declared } = cinatraOf(node);
    assert.deepEqual(declared, {
      riskClass: "write", requiresApproval: false, publishes: true, packageName: pkg.name,
    });
    const keys = ["instanceId", "nodeId", ...extra];
    assert.deepEqual(node.data, {
      tool, input: Object.fromEntries(keys.map(k => [k, "{{ " + k + " }}"])), agent_run_id: "{{ agent_run_id }}",
    });
    assert.deepEqual(node.inputs, [...keys, "agent_run_id"].map(title => ({ title, type: "string" })));
    assert.deepEqual(oas.data_flow_connections.filter(e => e.destination_node.$component_ref === id)
      .map(e => [e.source_node.$component_ref, e.source_output, e.destination_input]),
      [...keys.map(k => ["proposal_check", k, k]), ["start", "cinatra_run_id", "agent_run_id"]]);
  });
}

test("every other step that can reach a connector declares publishes false or is read only", () => {
  for (const id of topLevelIds()) {
    if (id in writes) continue;
    const step = parts[id];
    if (NO_CONNECTOR_KINDS.includes(step.component_type)) continue;
    const cinatra = cinatraOf(step);
    if (cinatra.riskClass === "read_only" && !has(cinatra, "publishes")) continue;
    assert.equal(cinatra.publishes, false, `${id} declares publishes false`);
  }
  assert.equal(cinatraOf(parts.file_page).publishes, false);
  assert.deepEqual(carriersOf("publishes").filter((id) => cinatraOf(parts[id]).publishes === true), Object.keys(writes).sort());
});

test("an approved artifact review comes directly before the write, drawn by the application", () => {
  const into = oas.control_flow_connections.filter((edge) => edge.to_node.$component_ref === "write_branch");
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
