// cinatra-ai/cinatra#7486: an answer that is missing is noticed before the
// page snapshot, its review and the write, not after the write.
//
// The read step and the compose step are model steps. The application stops a
// model step only when every declared output is missing. A single one that is
// left out reaches the next step as null. answers_check looks at each answer
// the change needs. When one is missing, the run ends with a sentence that
// names it, nothing is filed and the write step does not run.
//
// The cases walk the flow's real steps and edges from compose_change on, and
// run the check's jq programs with the jq command line tool.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const oas = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const parts = oas.$referenced_components;

const START = { nodeId: "7", cinatra_run_id: "run-1" };
const READ = {
  title: "Opening hours",
  body: "<p>We open at nine.</p>",
  fieldValues: [{ field: "field_note", value: "Winter" }],
  address: "https://www.example.org/node/7",
  error: { code: "", message: "" },
  nodeStatus: "published",
  nodeBundle: "page",
  nodeLanguage: "en",
};
const COMPOSED = {
  pageTitle: "Opening hours",
  proposedFields: [{ field: "title", value: "Opening hours and holidays" }],
  pageForm: {
    cinatraCmsPage: 1,
    system: "drupal",
    page: { title: "Opening hours", address: null, cmsAddress: null },
    excerpts: [{ region: "title", position: 0, kind: "heading", level: 1, published: "Opening hours", proposed: "Opening hours and holidays" }],
  },
};
const SAVED = { nodeId: "7", changes: [{ field: "title", before: "Opening hours", after: "Opening hours and holidays" }], reason: "", outcome: "saved" };

// Each answer the change needs, the step that gives it and what a person reads when it is missing.
const NEEDED = [
  ["proposedFields", "compose_change", "the list of the changes"],
  ["pageForm", "compose_change", "the comparison of the old and the new text"],
  ["title", "read_node", "the page's title"],
  ["body", "read_node", "the page's text"],
  ["fieldValues", "read_node", "the page's other fields"],
  ["nodeStatus", "read_node", "whether the page is public"],
  ["nodeLanguage", "read_node", "the page's language"],
  ["error", "read_node", "whether the page could be read"],
];
const missing = (...names) =>
  `Nothing was saved, because the agent did not get everything it needs for this change. Missing: ${names.join(", ")}.`;

/** `x | tojson` with every backtick escaped, the one slot form of the two hand-over steps; twice for a text of the later one. */
const SLOT = /\{\{ (\w+) \| tojson (\| tojson )?\| replace\('`', '\\\\u0060'\) \}\}/g;
function renderTemplate(template, inputs) {
  const body = template.replace(/\{#[\s\S]*?#\}/g, "");
  assert.doesNotMatch(body.replace(SLOT, ""), /\{\{|\{%/, "the template holds only the slot form");
  return body.replace(SLOT, (_m, name, twice) => {
    assert.ok(name in inputs, `${name} has a source`);
    const once = JSON.stringify(inputs[name] ?? null);
    return (twice ? JSON.stringify(once) : once).replaceAll("`", "\\u0060");
  });
}

function extract(node, text) {
  const out = {};
  for (const { title, default: stated } of node.outputs) {
    try {
      out[title] = JSON.parse(execFileSync("jq", ["-c", node.output_values[title]], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }));
    } catch {
      out[title] = stated;
    }
  }
  return out;
}

/** Walks the flow from compose_change to its end; answers the steps passed, the refusal sentence and the outputs. */
function run({ read = {}, composed = {}, wrote = SAVED, handOver = (text) => text } = {}) {
  const values = { start: START, read_node: { ...READ, ...read } };
  const answers = {
    compose_change: { ...COMPOSED, ...composed },
    file_page: { artifactId: "a-1", representationRevisionId: "r-1" },
    gather_page_review: { reviewTargets: "[]" },
    page_review_gate: {},
    load_node: wrote,
    outcome_refuse_run: { ok: true },
  };
  const steps = [];
  const ran = ["start", "read_node"];
  let sentence = null;
  let at = "compose_change";
  for (;;) {
    const node = parts[at];
    const inputs = {};
    // The step that ran last gives the value of an input with more than one source.
    for (const id of ran) {
      for (const edge of oas.data_flow_connections) {
        if (edge.source_node.$component_ref === id && edge.destination_node.$component_ref === at) inputs[edge.destination_input] = values[id][edge.source_output];
      }
    }
    steps.push(at);
    if (node.component_type === "EndNode") {
      return { steps, sentence, end: Object.fromEntries(node.outputs.map((o) => [o.title, o.title in inputs ? inputs[o.title] : o.default])) };
    }
    let branch;
    if (node.component_type === "PluginTemplateNode") values[at] = { output: at === "answers_wrap" ? handOver(renderTemplate(node.template, inputs)) : renderTemplate(node.template, inputs) };
    else if (node.component_type === "PluginExtractNode") values[at] = extract(node, inputs.text);
    else if (node.component_type === "BranchingNode") branch = node.mapping[inputs.verdict] ?? "default";
    else values[at] = answers[at] ?? {};
    if (at === "outcome_refuse_run") sentence = inputs.sentence;
    ran.push(at);
    const next = oas.control_flow_connections.filter((e) => e.from_node.$component_ref === at && (branch === undefined || e.from_branch === branch));
    assert.equal(next.length, 1, `${at} leads to one step`);
    at = next[0].to_node.$component_ref;
  }
}

const ACTS = ["file_page", "gather_page_review", "page_review_gate", "load_node"];

function assertStopped(result, sentence) {
  for (const step of ACTS) assert.ok(!result.steps.includes(step), `${step} does not run`);
  assert.equal(result.sentence, sentence, "the run is refused with the sentence");
  assert.deepEqual(result.end, { nodeId: "7", changes: [], reason: sentence });
}

test("A1 with every answer there, the change goes on to its snapshot, its review and the write", () => {
  const result = run();
  assert.deepEqual(result.steps.filter((s) => ACTS.includes(s)), ACTS);
  assert.equal(result.sentence, null);
  assert.deepEqual(result.end, { nodeId: "7", changes: SAVED.changes, reason: "" });
});

for (const [name, source, words] of NEEDED) {
  test(`A2 a missing ${name} ends the run before the snapshot, and nothing is written`, () => {
    const side = source === "read_node" ? "read" : "composed";
    assertStopped(run({ [side]: { [name]: null } }), missing(words));
    assertStopped(run({ [side]: { [name]: undefined } }), missing(words));
    assertStopped(run({ [side]: { [name]: 7 } }), missing(words));
  });
}

test("A3 an answer without its own content is missing too", () => {
  assertStopped(run({ composed: { pageForm: {} } }), missing("the comparison of the old and the new text"));
  assertStopped(run({ read: { error: {} } }), missing("whether the page could be read"));
  assertStopped(run({ read: { nodeStatus: "" } }), missing("whether the page is public"));
});

test("A3b a change without its field or its new value, or a field of the page without its name, is missing", () => {
  for (const entry of [{ field: "body" }, { field: "body", value: null }, { value: "y" }, { field: "", value: "y" }, {}, null]) {
    assertStopped(run({ composed: { proposedFields: [...COMPOSED.proposedFields, entry] } }), missing("the list of the changes"));
  }
  assertStopped(run({ read: { fieldValues: [{ value: "Winter" }] } }), missing("the page's other fields"));
});

test("A4 several missing answers are all named", () => {
  assertStopped(
    run({ read: Object.fromEntries(NEEDED.filter((n) => n[1] === "read_node").map(([n]) => [n, null])), composed: { proposedFields: null, pageForm: null } }),
    // Without the status it is not known whether the language counts.
    missing(...NEEDED.filter(([n]) => n !== "nodeLanguage").map((n) => n[2])),
  );
});

test("A5 an answer that is there goes on, whatever it says: the later steps judge it", () => {
  for (const given of [
    { read: { body: "" } },
    { read: { fieldValues: [] } },
    { read: { nodeStatus: "unknown" } },
    { read: { body: "A `tick`, \"quotes\", a \\ and\n```json\n{}\n```" } },
    { composed: { proposedFields: [{ field: "body", value: "" }] } },
    { read: { nodeLanguage: "" } },
    { read: { nodeStatus: "draft", nodeLanguage: null } },
    { read: { nodeLanguage: null }, composed: { proposedFields: [] } },
    { composed: { proposedFields: [], pageForm: { ...COMPOSED.pageForm, excerpts: [] } } },
  ]) {
    assert.ok(run(given).steps.includes("load_node"), JSON.stringify(given));
  }
});

test("A5b a write that is refused ends with its own sentence", () => {
  const reason = "The page changed since it was read.";
  const result = run({ wrote: { nodeId: "7", changes: [], reason, outcome: "refused" } });
  assert.equal(result.sentence, reason);
  assert.deepEqual(result.end, { nodeId: "7", changes: [], reason });
});

test("A6 a check that cannot run ends the run before the snapshot", () => {
  assertStopped(run({ handOver: () => "not a JSON text" }), "The answers this change needs could not be checked. Nothing was saved.");
});

test("A7 every step that files, asks or writes is reached only through the check", () => {
  const reached = new Set(["start"]);
  for (const from of reached) {
    for (const e of oas.control_flow_connections) {
      if (e.from_node.$component_ref === from && e.to_node.$component_ref !== "answers_check") reached.add(e.to_node.$component_ref);
    }
  }
  assert.deepEqual([...reached], ["start", "read_node", "compose_change", "answers_wrap"]);
});
