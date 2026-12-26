import { test } from "node:test";
import assert from "node:assert/strict";
import { oas, parts, inputsFor, renderWrap, extract, nextNode, renderMessage } from "./flow-helpers.mjs";

const { proposal_check: check, proposal_check_wrap: wrap, load_node: write } = parts;
const title = { field: "title", value: "New" };
const body = { field: "body", value: "Text" };
const note = { field: "field_note", value: "Note" };
const old = { ...note, value: "Old" };
const unknown = { field: "field_other", value: "Other" };
const address = "https://example.org";
const base = {
  nodeId: "3", instanceId: "site", instructions: "Edit", nodeBundle: "page",
  nodeStatus: "published", nodeLanguage: "en", error: { code: "" }, address,
  title: "Old", body: "Old", fieldValues: [old], proposedFields: [title], missingFields: [],
};

function accepts(fields, current = "Old", url = address) {
  return {
    verdict: "ok", refusal: "", fields,
    rows: [...(current ? [[current]] : []), ...(url ? [[url]] : []), ...fields.map(f => [f.field, f.value])],
    action: fields.length ? "writes these fields" : "no field to write",
    rule: fields.length ? "Apply only the fields explicitly requested; build fields from proposedFields."
      : "If none needs changing, make no content write.",
  };
}

function refuses(refusal, rule = "Never write when error.code is non-empty or nodeStatus is unknown.") {
  return { verdict: "refused", refusal, rows: [], fields: [], action: "refuses", rule };
}

const read = refuses("The page could not be read, so no edit can be saved.", "Do not guess a status, bundle, field or value.");
const status = refuses("The page's status was not read as published or draft, so no edit can be saved.");
const language = refuses("The page's language was not read, so no edit can be saved.",
  "A published edit requires the non-empty language from the actual read; never guess the site default.");
const malformed = refuses("The proposed change names a field twice or a field that cannot be changed, so nothing was saved.",
  "Do not guess a status, bundle, field or value.");
// These limits stop the run before dispatch. The write instructions cover the refusal outcome.
const denial = "A tool error, a tool denial or refusal, pending_review, a rejected review, a failed or unverified readback, an uncertain outcome after writer dispatch, a read error or unknown status, and a reviewed proposal with a differing field that saved nothing are always refused.";
const empty = refuses("A field cannot be emptied by this agent, so nothing was saved.", denial);
const large = refuses("The change is too long to be released, so nothing was saved.", denial);
const edit = accepts([title]), none = accepts([]), noAddress = accepts([title], "Old", "");
const held = "0".repeat(64);
const budget = 65536 - Buffer.byteLength(JSON.stringify({
  ...base, missingFields: undefined, body: "", fieldValues: [], proposedFields: [{ ...title, value: "" }],
  artifactId: held, representationRevisionId: held, agent_run_id: held,
}));
const at = { ...title, value: "é" + "x".repeat(budget - 2) };
const below = { ...title, value: at.value.slice(0, -1) };

for (const key of ["title", "body", "fieldValues", "proposedFields"]) {
  test(`the wrap requires ${key}`, () => {
    const source = key === "proposedFields" ? parts.compose_change : parts.read_node;
    for (const ports of [source.outputs, wrap.inputs]) {
      assert.equal(Object.hasOwn(ports.find(port => port.title === key), "default"), false);
    }
    const values = { ...base };
    delete values[key];
    assert.throws(() => renderWrap(values, wrap), new RegExp(`the slot ${key} has an input`));
  });
}

const breaks = ["\n@", "@\n", "status\n@", "@\nstatus"];
const multiline = { ...title, value: "\nNew" };
const cases = [
  ...breaks.flatMap(pattern => [
    ["nodeId", JSON.stringify(pattern), { nodeId: pattern.replace("@", base.nodeId) }, read],
    ["nodeLanguage", JSON.stringify(pattern), { nodeLanguage: pattern.replace("@", base.nodeLanguage) }, language],
  ]),
  ...["status", "langcode", "uid", "field_", "Field_x", ...breaks.map(p => p.replace("@", "field_a"))].flatMap(field => {
    const proposedFields = [{ ...note, field }], fieldValues = [{ ...old, field }];
    return [
      ["proposal", JSON.stringify(field), { proposedFields }, malformed],
      ["read", JSON.stringify(field), { fieldValues }, read],
      ["both", JSON.stringify(field), { fieldValues, proposedFields }, read],
    ];
  }),
  ...[title, body].map(item => ["fieldValues", item.field, { fieldValues: [item] }, read]),
  ["title", "empty first line", { proposedFields: [multiline] }, accepts([multiline])],
  ...[["body"], ["title"], ["title", "body"]].flatMap(missingFields =>
    [title, body].map(item => [
      "missingFields", `${missingFields.join(" and ")} with a ${item.field} change`,
      { missingFields, ...Object.fromEntries(missingFields.map(name => [name, ""])), proposedFields: [item] },
      missingFields.join() === "body" && item === title ? edit : read,
    ])),
  ["missingFields", "body with a title and a body change", { missingFields: ["body"], body: "", proposedFields: [title, body] }, read],
  ["missingFields", "body with an empty body in the change", { missingFields: ["body"], body: "", proposedFields: [{ ...body, value: "" }] }, read],
  ["missingFields", "body with a field_note change", { missingFields: ["body"], body: "", proposedFields: [note] }, accepts([note])],
  ["missingFields", "body with no change", { missingFields: ["body"], body: "", proposedFields: [] }, none],
  ["missingFields", "unknown name", { missingFields: ["summary"] }, read],
  ["missingFields", "null", { missingFields: null }, read],
  ["missingFields", "text", { missingFields: "body" }, read],
  ["missingFields", "omitted", { missingFields: undefined }, read],
  ...[title, body, note].flatMap(({ field }) => [
    ["empty on empty", "", ""],
    ["white space on empty", "", " \t"],
    ["white space on white space", "\u00a0", " \t"],
  ].map(([label, before, value]) => [
    field, label, {
      ...(field === note.field ? { fieldValues: [{ field, value: before }] } : { [field]: before }),
      proposedFields: [{ field, value }],
    }, field === title.field ? accepts([], "") : none,
  ])),
  ["title", "keep surrounding spaces", { proposedFields: [{ ...title, value: " Old " }] }, accepts([{ ...title, value: " Old " }])],
  ...[
    ["nodeId", read, read, read, read, "04", edit],
    ["instanceId", read, read, read, read, "other", edit],
    ["nodeStatus", status, status, status, status, "draft", edit],
    ["nodeLanguage", language, language, language, language, "en_US-2", edit],
    ["error", read, read, read, read, { code: "failed" }, read],
    ["address", noAddress, noAddress, noAddress, noAddress, address + "/page", accepts([title], "Old", address + "/page")],
  ].flatMap(([key, missing, nil, blank, wrong, other, changed]) => [
    ["missing", undefined, missing], ["null", null, nil], ["empty", key === "error" ? {} : "", blank],
    ["wrong type", 1, wrong], ["unchanged", base[key], edit], ["changed", other, changed],
  ].map(([label, value, expected]) => [key, label, { [key]: value }, expected])),
  ["nodeId", "zero", { nodeId: "00" }, read],
  ["error.code", "null", { error: { code: null } }, read],
  ["error.code", "wrong type", { error: { code: false } }, read],
  ["nodeLanguage", "invalid", { nodeLanguage: "en!" }, language],
  ["nodeStatus", "unknown before malformed proposal", { nodeStatus: "unknown", proposedFields: null }, status],
  ...[title, body, note].flatMap(item => {
    const { field } = item;
    const change = accepts([item]);
    const blank = accepts([item], field === "title" ? "" : "Old");
    return [
      ["null", null, read, malformed], ["empty", "", blank, empty], ["wrong type", 1, read, malformed],
      ["unchanged", "Old", change, none], ["changed", item.value, field === "title" ? accepts([], item.value) : none, change],
      ["white space", " \t\u00a0", blank, empty],
    ].flatMap(([label, value, before, after]) => [
      [field + " read", label, { proposedFields: [item], ...(item === note ? { fieldValues: [{ field, value }] } : { [field]: value }) }, before],
      [field + " proposed", label, { proposedFields: [{ field, value }] }, after],
    ]);
  }),
  ...[title, body, note].map(({ field }) => [field, "missing value", { proposedFields: [{ field }] }, malformed]),
  ["fieldValues", "empty", { fieldValues: [] }, edit],
  ["fieldValues", "unchanged", { fieldValues: [old] }, edit],
  ["fieldValues", "changed", { fieldValues: [{ ...old, value: "Other" }] }, edit],
  ...[
    ["null", null], ["text", "invalid"], ["JSON text", JSON.stringify([old])],
    ["no value", [{ field: note.field }]], ["numeric value", [{ ...old, value: 1 }]], ["no name", [{ value: "Old" }]],
    ["empty name", [{ ...old, field: "" }]], ["duplicate", [old, old]], ["extra key", [{ ...old, extra: true }]], ["null entry", [null]],
  ].flatMap(([label, fieldValues]) => [
    ["fieldValues with title", label, { fieldValues }, read],
    ["fieldValues with field_note", label, { fieldValues, proposedFields: [note] }, read],
  ]),
  ["proposedFields", "empty before missing language", { nodeLanguage: "", proposedFields: [{ ...title, value: "" }] }, empty],
  ["proposedFields", "unknown before empty", { proposedFields: [{ ...title, value: "" }, unknown] }, malformed],
  ["proposedFields", "empty title beside body", { proposedFields: [{ ...title, value: "" }, body] }, empty],
  ["proposedFields", "unknown", { proposedFields: [unknown] }, malformed],
  ["proposedFields", "unknown beside known", { proposedFields: [title, unknown] }, malformed],
  ["proposedFields", "duplicate", { proposedFields: [title, title] }, malformed],
  ["proposedFields", "extra key", { proposedFields: [{ ...title, extra: true }] }, malformed],
  ["proposedFields", "null entry", { proposedFields: [null] }, malformed],
  ["proposedFields", "missing name", { proposedFields: [{ value: "New" }] }, malformed],
  ["proposedFields", "empty name", { proposedFields: [{ field: "", value: "New" }] }, malformed],
  ["proposedFields", "object", { proposedFields: title }, malformed],
  ["proposedFields", "null", { proposedFields: null }, malformed],
  ["proposedFields", "draft empty", { proposedFields: [], nodeStatus: "draft" }, none],
  ["proposedFields", "published empty", { proposedFields: [] }, none],
  ["proposedFields", "published empty without language", { proposedFields: [], nodeLanguage: undefined }, none],
  ["proposedFields", "published change", {}, edit],
  ["proposedFields", "draft change without language", { nodeStatus: "draft", nodeLanguage: null }, edit],
  ["proposedFields", "unchanged empty body", { body: "", proposedFields: [{ ...body, value: "" }, title] }, edit],
  ["proposedFields", "order", { proposedFields: [note, { ...title, value: "Old" }, body] }, accepts([note, body])],
  ["instructions", "backticks", { instructions: "```", body: "```", proposedFields: [body] }, accepts([body])],
  ["title", "65535 bytes", { proposedFields: [below] }, accepts([below])],
  ["title", "65536 bytes", { proposedFields: [at] }, accepts([at])],
  ["title", "65537 bytes", { proposedFields: [{ ...at, value: at.value + "x" }] }, large],
  ["body", "long changed body before edit", { body: "x".repeat(100000), proposedFields: [body] }, large],
  ["title", "long unchanged body", { body: "x".repeat(100000) }, edit],
];

function outsideReadSchema(patch) {
  return Object.entries(patch).some(([key, value]) => {
    const output = parts.read_node.outputs.find(o => o.title === key);
    if (!output) return false;
    if (output.type === "string") return typeof value !== "string";
    if (key === "error") return !value || typeof value !== "object" || ("code" in value && typeof value.code !== "string");
    if (key === "missingFields") return !Array.isArray(value);
    return !Array.isArray(value) || value.some(entry =>
      !entry || typeof entry.field !== "string" || typeof entry.value !== "string" || Object.keys(entry).length !== 2);
  });
}

for (const [key, label, patch, expected] of cases) {
  const source = outsideReadSchema(patch) ? " (outside the declared read outputs)" : "";
  test(`${key} ${label}${source} — ${expected.action}. Checks the write list and instructions, not what the model sends`, () => {
    const input = JSON.parse(JSON.stringify({ ...base, ...patch }));
    const { nodeId, instanceId, instructions, proposedFields, ...read_node } = input;
    const sources = { start: { nodeId, instanceId, instructions }, read_node, compose_change: { proposedFields }, file_page: {} };
    const values = inputsFor(wrap.id, sources);
    assert.deepEqual(values, { ...Object.fromEntries(wrap.inputs.map(i => [i.title, i.default])), ...input });
    const result = extract(renderWrap(values, wrap), check);
    sources.proposal_check = result;
    const next = nextNode("proposal_branch", inputsFor("proposal_branch", sources).verdict);
    const files = next === "file_page";
    assert.equal(result.verdict, expected.verdict);
    assert.equal(result.refusal, expected.refusal);
    assert.equal(next, expected.action === "refuses" ? "proposal_refuse_run" : "file_page");
    assert.ok(write.data.system.includes(expected.rule));
    assert.deepEqual(result.proposedFields, expected.fields);
    const names = expected.fields.map(f => f.field);
    assert.equal(result.bodyBefore, names.includes("body") ? values.body : "");
    assert.deepEqual(result.fieldValuesBefore, names.includes(note.field) ? values.fieldValues : []);
    if (!files) {
      assert.equal(inputsFor(next, sources).sentence, expected.refusal);
      const fallback = inputsFor("proposal_refused", sources);
      const message = renderMessage(parts.proposal_refused, { ...fallback, nodeId: fallback.nodeId ?? "" });
      assert.equal(JSON.parse(message).reason, expected.refusal);
    }
    const inputs = inputsFor(write.id, sources);
    assert.deepEqual(inputs.proposedFields, expected.fields);
    assert.equal(inputs.body, result.bodyBefore);
    assert.deepEqual(inputs.fieldValues, result.fieldValuesBefore);
    const rows = files ? write.metadata.cinatra.publishRows.flatMap(row => {
      const value = inputs[row.input];
      if (row.kind === "list") return value.map(record => row.columns.map(column => record[column.field]));
      return typeof value === "string" && value.trim() ? [[value]] : [];
    }) : [];
    assert.deepEqual(rows, expected.rows);
    assert.ok(rows.flat().every(cell => cell.trim()));
  });
}

test("the read lists missing title and body fields separately from empty text", () => {
  const output = parts.read_node.outputs.find(o => o.title === "missingFields");
  assert.equal(output.type, "array");
  assert.deepEqual(output.json_schema.items, { type: "string", enum: ["title", "body"] });
  assert.deepEqual(wrap.inputs.find(i => i.title === "missingFields").default, ["title"]);
  const { system } = parts.read_node.data;
  assert.match(system, /`missingFields` .*`title` and `body` that the site did not return/);
  assert.match(system, /Do not list a field returned empty\. Use \[\] on a complete or failed read\./);
  assert.doesNotMatch(system, /the empty string when the read carries no `body`/);
});

test("card byte count covers all write inputs", () => {
  // cinatra-ai/cinatra packages/agents/src/publish-decision-actions.ts:79 and :357-372
  const edges = oas.data_flow_connections.filter(e => e.destination_node.$component_ref === write.id);
  const keys = check.output_values.verdict.match(/def card: \{([^}]+)\}/)[1].split(",").map(k => k.split(":")[0]);
  assert.deepEqual(keys.sort(), edges.map(e => e.destination_input).sort());
  assert.equal(new Set(Object.values(check.output_values).map(program => program.split("check | .")[0])).size, 1);
});

test("proposal text outside JSON leaves the refusal defaults", () => {
  const result = extract("invalid", check, true);
  assert.deepEqual(result, { verdict: "", proposedFields: [], refusal: malformed.refusal, bodyBefore: "", fieldValuesBefore: [] });
  assert.equal(nextNode("proposal_branch", result.verdict), "proposal_refuse_run");
  assert.deepEqual(parts.proposal_branch.mapping, { ok: "ok" });
  assert.equal(check.retry, false);
  assert.deepEqual(inputsFor(check.id, { proposal_check_wrap: { output: "invalid" } }), { text: "invalid" });
  assert.deepEqual(inputsFor("proposal_branch", { proposal_check: result }), { verdict: "" });
  assert.equal(parts.proposal_refuse_run.data.input.sentence, "{{ sentence }}");
  assert.equal(parts.proposal_refuse_run.inputs.find(i => i.title === "sentence").default, malformed.refusal);
  assert.equal(parts.proposal_refused.inputs.find(i => i.title === "reason").default, malformed.refusal);
});
