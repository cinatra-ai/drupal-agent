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
  bodyRead: "yes",
  fieldValues: [{ field: "field_note", value: "Winter" }],
  address: "https://www.example.org/node/7",
  error: { code: "", message: "" },
  nodeStatus: "published",
  nodeBundle: "page",
  nodeLanguage: "en",
};
const COMPOSED = {
  task: "edit",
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
    request_kind: { output: "edit" },
    load_node: wrote,
    outcome_refuse_run: { ok: true },
  };
  const steps = [];
  const ran = ["start", "read_node"];
  const given = {};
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
    given[at] = inputs;
    if (node.component_type === "EndNode") {
      return { steps, sentence, given, end: Object.fromEntries(node.outputs.map((o) => [o.title, o.title in inputs ? inputs[o.title] : o.default])) };
    }
    let branch;
    if (node.component_type === "PluginTemplateNode" && !(at in answers)) values[at] = { output: at === "answers_wrap" ? handOver(renderTemplate(node.template, inputs)) : renderTemplate(node.template, inputs) };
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

test("A3c a comparison without a part that the review draws is missing; what may be empty goes on", () => {
  const { pageForm } = COMPOSED;
  const [block] = pageForm.excerpts;
  const without = (whole, name) => Object.fromEntries(Object.entries(whole).filter(([key]) => key !== name));
  const withBlocks = (...excerpts) => ({ ...pageForm, excerpts });
  for (const form of [
    ...["cinatraCmsPage", "system", "page"].map((name) => without(pageForm, name)),
    { ...pageForm, page: without(pageForm.page, "title") },
    ...["region", "position", "kind", "published", "proposed"].flatMap((name) => [withBlocks(block, without(block, name)), withBlocks({ ...block, [name]: null })]),
    withBlocks(null),
  ]) {
    assertStopped(run({ composed: { pageForm: form } }), missing("the comparison of the old and the new text"));
  }
  for (const form of [
    withBlocks({ ...block, published: "" }, { ...block, region: "body", proposed: "" }),
    withBlocks(without(block, "level")),
    { ...pageForm, page: { title: "" } },
  ]) {
    assert.ok(run({ composed: { pageForm: form } }).steps.includes("load_node"), JSON.stringify(form));
  }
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

test("A5a the language is asked for only when a proposed field of a public page differs", () => {
  const read = { nodeLanguage: null };
  const same = [
    { field: "title", value: READ.title },
    { field: "body", value: READ.body },
    { field: "field_note", value: "Winter" },
  ];
  for (const proposedFields of [[same[0]], same]) assert.ok(run({ read, composed: { proposedFields } }).steps.includes("load_node"));
  for (const [stored, value] of [[5, "5"], ["5", 5]]) {
    assert.ok(run({ read: { ...read, fieldValues: [{ field: "field_n", value: stored }] }, composed: { proposedFields: [{ field: "field_n", value }] } }).steps.includes("load_node"));
  }
  for (const entry of [
    { field: "title", value: "New" },
    { field: "body", value: "" },
    { field: "field_note", value: "Winter " },
    { field: "field_other", value: "" },
  ]) {
    assertStopped(run({ read, composed: { proposedFields: [...same, entry] } }), missing("the page's language"));
  }
  // The comparison is the one of the check after the write, word for word.
  const defs = (step) => Object.values(parts[step].output_values).map((v) => new Map(v.split(/(?=\bdef \w+)/).filter((x) => x.startsWith("def ")).map((x) => [x.match(/^def \w+/)[0], x.slice(0, x.lastIndexOf(";") + 1)])));
  const [after] = defs("outcome_check");
  for (const before of defs("answers_check")) {
    for (const name of ["zeros", "jsnum", "hex2", "jsstr", "jsindex", "jsjson", "textof", "current", "replaced"]) {
      assert.ok(before.has(`def ${name}`), name);
      assert.equal(before.get(`def ${name}`), after.get(`def ${name}`), name);
    }
  }
});

test("A5f the language is not named when no change is known to differ; what the comparison lacks is named alone", () => {
  const changes = "the list of the changes";
  const fields = "the page's other fields";
  const text = "the page's present text, which this change would overwrite";
  const title = { field: "title", value: "A new title" };
  for (const [read, proposedFields, ...named] of [
    [{}, null, changes],
    [{}, "title", changes],
    [{}, [{ field: "title", value: null }], changes],
    [{}, [{ value: "A new title" }], changes],
    [{ title: null }, [title], "the page's title"],
    [{ fieldValues: null }, [{ field: "field_note", value: "x" }], fields],
    [{ fieldValues: [{ value: "x" }] }, [{ field: "field_note", value: "x" }], fields],
    [{ bodyRead: "no" }, [{ field: "body", value: "x" }], text],
    [{ body: null }, [{ field: "body", value: "x" }], text],
    // One change that is known to differ is enough, whatever else is missing.
    [{}, [{ field: "body", value: null }, title], changes, "the page's language"],
    [{ fieldValues: null }, [title], fields, "the page's language"],
  ]) {
    assertStopped(run({ read: { nodeStatus: "published", nodeLanguage: null, ...read }, composed: { proposedFields } }), missing(...named));
  }
});

test("A5g a change of a page field stops when the read gave no present value for that field, and only then", () => {
  const change = { proposedFields: [{ field: "field_note", value: "x" }] };
  for (const entry of [{ field: "field_note" }, { field: "field_note", value: null }]) {
    const fieldValues = [{ field: "field_other", value: "y" }, entry];
    for (const read of [{ nodeStatus: "draft" }, { nodeStatus: "published" }, { nodeStatus: "published", nodeLanguage: null }]) {
      assertStopped(run({ read: { ...read, fieldValues }, composed: change }), missing("the page's other fields"));
    }
    assert.ok(run({ read: { fieldValues } }).steps.includes("load_node"), "a change of the title goes on");
    const other = { proposedFields: [{ field: "field_other", value: "z" }] };
    assert.ok(run({ read: { fieldValues }, composed: other }).steps.includes("load_node"), "a change of another field goes on");
    assertStopped(run({ read: { nodeStatus: "published", nodeLanguage: null, fieldValues }, composed: other }), missing("the page's language"));
  }
  assert.ok(run({ read: { fieldValues: [{ field: "field_note", value: "" }] }, composed: change }).steps.includes("load_node"), "an empty value was read");
});

test("A5b a write that is refused ends with its own sentence", () => {
  const reason = "The page changed since it was read.";
  const result = run({ wrote: { nodeId: "7", changes: [], reason, outcome: "refused" } });
  assert.equal(result.sentence, reason);
  assert.deepEqual(result.end, { nodeId: "7", changes: [], reason });
});

const OVERWRITES = "the page's present text, which this change would overwrite";

test("A5c a change of the body stops when the read did not get the body", () => {
  const body = { field: "body", value: "" };
  for (const read of [{ body: "", bodyRead: "no" }, { body: "", bodyRead: null }, { body: null }]) {
    assertStopped(run({ read, composed: { proposedFields: [body] } }), missing(OVERWRITES));
    assertStopped(run({ read, composed: { proposedFields: [...COMPOSED.proposedFields, body] } }), missing(OVERWRITES));
  }
});

test("A5d a change of other fields goes on when the read did not get the body, and the write gets no body to save", () => {
  for (const read of [{ body: "", bodyRead: "no" }, { body: "", bodyRead: null }, { body: null }]) {
    const result = run({ read });
    assert.deepEqual(result.steps.filter((s) => ACTS.includes(s)), ACTS);
    assert.deepEqual(result.given.load_node.proposedFields, [{ field: "title", value: "Opening hours and holidays" }]);
    assert.equal(result.sentence, null);
  }
  // What the write step saves is built from that list alone.
  assert.match(parts.load_node.data.system, /Apply only the fields explicitly requested; build fields from proposedFields\./);
  assert.match(parts.load_node.data.system, /Build expectedFields only from the actual earlier read, for exactly the fields being edited\./);
});

test("A5e the read step says whether it got the body, and the compose step names a wanted change of a body it does not know", () => {
  assert.match(parts.read_node.data.system, /`bodyRead` \u2014 `yes` when the read carries `body`, also an empty one; `no` when it carries no `body`\./);
  assert.match(parts.compose_change.data.user, /- bodyRead: \{\{ bodyRead \}\}/);
  assert.match(parts.compose_change.data.system, /When the instructions then ask for a change of the body, answer one item for `body` with the empty string as its value/);
  assert.equal(run().given.compose_change.bodyRead, "yes");
});

test("A6 a check that cannot run ends the run before the snapshot", () => {
  assertStopped(run({ handOver: () => "not a JSON text" }), "The answers this change needs could not be checked. Nothing was saved.");
});

test("A7 an edit reaches the snapshot, the review and the write only through the check", () => {
  const next = (from, branch) =>
    oas.control_flow_connections.filter((e) => e.from_node.$component_ref === from && (branch === undefined || e.from_branch === branch)).map((e) => e.to_node.$component_ref);
  assert.deepEqual(next("compose_change"), ["request_kind"]);
  assert.deepEqual(next("request_kind"), ["request_branch"]);
  assert.deepEqual(next("request_branch", "edit"), ["answers_wrap"]);
  assert.deepEqual(next("answers_wrap"), ["answers_check"]);
  assert.deepEqual(next("answers_check"), ["answers_branch"]);
  assert.deepEqual(next("answers_branch", "complete"), ["file_page"]);
  assert.deepEqual(next("answers_branch", "default"), ["outcome_refuse_run"]);
});
