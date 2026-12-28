import { test } from "node:test";
import assert from "node:assert/strict";
import { oas, parts, inputsFor, renderWrap, extract, nextNode, renderMessage } from "./flow-helpers.mjs";

const { proposal_check: check, proposal_check_wrap: wrap } = parts;
const title = { field: "title", value: "New" };
const body = { field: "body", value: "Text" };
const note = { field: "field_note", value: "Note" };
const old = { ...note, value: "Old" };
const unknown = { field: "field_other", value: "Other" };
const address = "https://example.org";
const base = {
  nodeId: "3", instanceId: "site", publish: false, cinatra_run_id: "run", nodeBundle: "page",
  nodeStatus: "published", nodeLanguage: "en", error: { code: "" }, address,
  title: "Old", body: "Old", fieldValues: [old], proposedFields: [title], missingFields: [],
};

/** What the read of the binding answers for the page of `input`. */
function readBinding({ nodeId, instanceId, nodeLanguage, title, body, fieldValues }) {
  return JSON.parse(JSON.stringify({
    binding: { instanceId, target: address, nid: Number(nodeId), language: nodeLanguage, published: true,
      expected_default_revision_id: 10, expected_latest_revision_id: 10, expected_changed: 1700000000,
      workflow_fingerprint: "a".repeat(64), preimage_fingerprint: "c".repeat(64) },
    fields: { title, body, ...Object.fromEntries((Array.isArray(fieldValues) ? fieldValues : []).filter(Boolean).map(f => [f.field, f.value])) },
  }));
}
const withBinding = (input) => {
  const { binding, fields } = readBinding(input);
  return { ...input, binding, pageFields: fields };
};

function accepts(fields) {
  return { verdict: fields.length ? "write" : "no_change", refusal: "", fields };
}

function refuses(refusal) {
  return { verdict: "refused", refusal, fields: [] };
}

const read = refuses("The page could not be read, so no edit can be saved.");
const status = refuses("The page's status was not read as published or draft, so no edit can be saved.");
const language = refuses("The page's language was not read, so no edit can be saved.");
const malformed = refuses("The proposed change names a field twice or a field that cannot be changed, so nothing was saved.");
const empty = refuses("A field cannot be emptied by this agent, so nothing was saved.");
const large = refuses("The change is too long to be released, so nothing was saved.");
const edit = accepts([title]), none = accepts([]);
const budget = 65536 - Buffer.byteLength(JSON.stringify({
  instanceId: base.instanceId, nodeId: base.nodeId,
  agent_run_id: base.cinatra_run_id, fieldsJson: JSON.stringify({ title: "" }),
  expectedBindingJson: JSON.stringify(readBinding(base).binding),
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
    }, none,
  ])),
  ["title", "white space only change", { title: "A B", proposedFields: [{ ...title, value: "A  B" }] }, accepts([{ ...title, value: "A  B" }])],
  ["title", "keep surrounding spaces", { proposedFields: [{ ...title, value: " Old " }] }, accepts([{ ...title, value: " Old " }])],
  ...[
    ["nodeId", read, read, read, read, "04", edit],
    ["instanceId", read, read, read, read, "other", edit],
    ["nodeStatus", status, status, status, status, "draft", edit],
    ["nodeLanguage", language, language, language, language, "en_US-2", edit],
    ["error", read, read, read, read, { code: "failed" }, read],
    ["address", edit, edit, edit, edit, address + "/page", edit],
  ].flatMap(([key, missing, nil, blank, wrong, other, changed]) => [
    ["missing", undefined, missing], ["null", null, nil], ["empty", key === "error" ? {} : "", blank],
    ["wrong type", 1, wrong], ["unchanged", base[key], edit], ["changed", other, changed],
  ].map(([label, value, expected]) => [key, label, { [key]: value }, expected])),
  ["nodeId", "zero", { nodeId: "00" }, read],
  ["error.code", "white space", { error: { code: " " } }, read],
  ["error.code", "null", { error: { code: null } }, read],
  ["error.code", "wrong type", { error: { code: false } }, read],
  ["nodeLanguage", "invalid", { nodeLanguage: "en!" }, language],
  ["nodeStatus", "unknown before malformed proposal", { nodeStatus: "unknown", proposedFields: null }, status],
  ...[title, body, note].flatMap(item => {
    const { field } = item;
    const change = accepts([item]);
    return [
      ["null", null, read, malformed], ["empty", "", change, empty], ["wrong type", 1, read, malformed],
      ["unchanged", "Old", change, none], ["changed", item.value, none, change],
      ["white space", " \t\u00a0", change, empty],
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
  ["proposedFields", "list as text", { proposedFields: "[]" }, malformed],
  ["proposedFields", "object", { proposedFields: title }, malformed],
  ["proposedFields", "null", { proposedFields: null }, malformed],
  ["proposedFields", "draft empty", { proposedFields: [], nodeStatus: "draft" }, none],
  ["proposedFields", "published empty", { proposedFields: [] }, none],
  ["proposedFields", "published empty without language", { proposedFields: [], nodeLanguage: undefined }, none],
  ["proposedFields", "published change", {}, edit],
  ["proposedFields", "draft change without language", { nodeStatus: "draft", nodeLanguage: null }, edit],
  ["proposedFields", "unchanged empty body", { body: "", proposedFields: [{ ...body, value: "" }, title] }, edit],
  ["proposedFields", "order", { proposedFields: [note, { ...title, value: "Old" }, body] }, accepts([note, body])],
  ["body", "backticks", { body: "```", proposedFields: [body] }, accepts([body])],
  ["title", "65535 bytes", { proposedFields: [below] }, accepts([below])],
  ["title", "65536 bytes", { proposedFields: [at] }, accepts([at])],
  ["title", "65537 bytes", { proposedFields: [{ ...at, value: at.value + "x" }] }, large],
  ["body", "long changed body before edit", { body: "x".repeat(100000), proposedFields: [body] }, accepts([body])],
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
  test(`${key} ${label}${source} expects ${expected.verdict}`, () => {
    const input = JSON.parse(JSON.stringify({ ...base, ...patch }));
    const { nodeId, instanceId, cinatra_run_id, proposedFields, publish, ...read_node } = input;
    const sources = { start: { nodeId, instanceId, cinatra_run_id }, read_node, compose_change: { proposedFields, publish },
      read_binding: readBinding(input) };
    const values = inputsFor(wrap.id, sources);
    assert.deepEqual(values, { ...Object.fromEntries(wrap.inputs.map(i => [i.title, i.default])),
      ...JSON.parse(JSON.stringify(withBinding(input))) });
    const result = extract(renderWrap(values));
    sources.proposal_check = result;
    const next = nextNode("proposal_branch", inputsFor("proposal_branch", sources).verdict);
    assert.equal(result.verdict, expected.verdict);
    assert.equal(result.refusal, expected.refusal);
    assert.equal(next, { write: "file_page", no_change: "emit_output", refused: "proposal_refuse_run" }[expected.verdict]);
    if (expected.verdict === "refused") {
      assert.equal(inputsFor(next, sources).sentence, expected.refusal);
      const fallback = inputsFor("proposal_refused", sources);
      const message = renderMessage(parts.proposal_refused, { ...fallback, nodeId: fallback.nodeId ?? "" });
      assert.equal(JSON.parse(message).reason, expected.refusal);
    }
    if (next !== "file_page") {
      assert.deepEqual(result.changes, []);
      assert.deepEqual(result.pages, []);
      assert.equal(result.writeStep, "");
      return;
    }
    const before = { title: input.title, body: input.body,
      ...Object.fromEntries(input.fieldValues.map(f => [f.field, f.value])) };
    assert.deepEqual(result.changes, expected.fields.map(({ field, value }) => ({ field, before: before[field], after: value })));
    assert.deepEqual(JSON.parse(result.fieldsJson), Object.fromEntries(expected.fields.map(f => [f.field, f.value])));
    if (input.nodeStatus === "published") assert.deepEqual(JSON.parse(result.expectedBindingJson), sources.read_binding.binding);
    else assert.equal(result.expectedBindingJson, "");
    assert.equal(result.nodeId, nodeId.replace(/^0+/, ""));
    assert.equal(result.instanceId, instanceId);
    assert.equal(result.pages.length, 1);
    // The review names the page as it will be: a changed title is the new one.
    const newTitle = expected.fields.find(({ field }) => field === "title")?.value;
    assert.equal(result.pages[0].title, newTitle ?? (input.title.trim() ? input.title : result.nodeId));
    const url = typeof input.address === "string" && input.address ? input.address : null;
    // The filed page holds exactly what each saving step hands to the site.
    const { cinatraCall } = JSON.parse(result.pages[0].content);
    for (const step of ["update_page", "change_public_page", "publish_page"]) {
      const { agent_run_id, ...call } = inputsFor(step, sources);
      for (const [name, value] of Object.entries(call)) assert.deepEqual(cinatraCall[name], value, `${step} ${name}`);
    }
    assert.deepEqual(JSON.parse(result.pages[0].content).page,
      { title: input.title.trim() ? input.title : result.nodeId, address: url, cmsAddress: url && url + "/edit" });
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

test("all outputs share the proposal check and have defaults", () => {
  const prefix = check.output_values.verdict.split("proposal | .verdict")[0];
  for (const output of check.outputs) {
    assert.ok(Object.hasOwn(output, "default"));
    assert.ok(check.output_values[output.title].startsWith(prefix));
  }
});

test("proposal text outside JSON leaves the refusal defaults", () => {
  const result = extract("invalid", check, true);
  assert.deepEqual(result, { verdict: "", refusal: malformed.refusal, writeStep: "", publishAfter: "no",
    instanceId: "", nodeId: "", fieldsJson: "", expectedBindingJson: "", pages: [], changes: [] });
  assert.equal(nextNode("proposal_branch", result.verdict), "proposal_refuse_run");
  assert.deepEqual(parts.proposal_branch.mapping, { write: "write", no_change: "no_change" });
  assert.equal(check.retry, false);
  assert.deepEqual(inputsFor(check.id, { proposal_check_wrap: { output: "invalid" } }), { text: "invalid" });
  assert.deepEqual(inputsFor("proposal_branch", { proposal_check: result }), { verdict: "" });
  assert.equal(parts.proposal_refuse_run.data.input.sentence, "{{ sentence }}");
  assert.equal(parts.proposal_refuse_run.inputs.find(i => i.title === "sentence").default, malformed.refusal);
  assert.equal(parts.proposal_refused.inputs.find(i => i.title === "reason").default, malformed.refusal);
});

test("a public page is changed only from the state that was read with the binding", () => {
  const good = withBinding(base);
  const answer = (patch) => extract(renderWrap({ ...good, ...patch }));
  assert.equal(answer({}).writeStep, "public");
  assert.equal(answer({ publish: true }).writeStep, "public");
  assert.equal(answer({ publish: true }).publishAfter, "no");
  for (const [label, patch] of Object.entries({
    "no binding": { binding: {} },
    "another page": { binding: { ...good.binding, nid: 4 } },
    "another site": { binding: { ...good.binding, instanceId: "other" } },
    "another language": { binding: { ...good.binding, language: "de" } },
    "a page that is not public any more": { binding: { ...good.binding, published: false } },
    "a value that differs from the one the review shows as before": { pageFields: { ...good.pageFields, title: "Saved meanwhile" } },
    "a field the site did not return": { pageFields: { body: "Old" } },
    "a field with parts of its own": { pageFields: { ...good.pageFields, title: [{ value: "Old", extra: "x" }] } },
  })) {
    const result = answer(patch);
    assert.equal(result.verdict, "refused", label);
    assert.equal(result.refusal, read.refusal, label);
    assert.deepEqual(result.pages, [], label);
  }
  // A field that the change leaves alone may differ in form.
  assert.equal(answer({ pageFields: { ...good.pageFields, field_note: [{ uri: "x" }] } }).verdict, "write");
  const numbers = { fieldValues: [{ field: "field_count", value: "3" }], proposedFields: [{ field: "field_count", value: "4" }] };
  assert.equal(answer({ ...numbers, pageFields: { field_count: 3 } }).verdict, "write", "a stored number is read as its text");
});

test("only a change to a public page reads the binding", () => {
  const { template } = parts.public_change_road;
  assert.match(template, /\{% if nodeStatus == "published" and proposedFields %\}public\{% else %\}other\{% endif %\}$/);
  assert.equal(nextNode("public_change_branch", "public"), "read_binding");
  for (const other of ["other", ""]) assert.equal(nextNode("public_change_branch", other), "proposal_check_wrap");
  assert.deepEqual(inputsFor("read_binding", { start: { nodeId: "3", instanceId: "site", cinatra_run_id: "run" } }),
    { instanceId: "site", nodeId: "3", agent_run_id: "run" });
});

test("a refused public change ends the run as failed with the site's sentence", () => {
  assert.match(parts.public_result.template, /\{% if ok == true %\}saved\{% else %\}refused\{% endif %\}$/);
  assert.equal(nextNode("public_result_branch", "saved"), "emit_output");
  for (const other of ["refused", ""]) assert.equal(nextNode("public_result_branch", other), "write_refusal");
  assert.equal(parts.write_refuse_run.data.tool, "run_refuse");
  const sources = { start: { nodeId: "3", cinatra_run_id: "run" }, change_public_page: { ok: false, message: "The page changed." } };
  assert.equal(refusalSentence(sources), "The page changed.");
  assert.deepEqual(inputsFor("write_refuse_run", { start: sources.start, write_refusal: { output: "The page changed." } }),
    { sentence: "The page changed.", cinatra_run_id: "run" });
  assert.deepEqual(inputsFor("public_result", { change_public_page: {} }), { ok: false }, "no answer is no success");
});

/** What the result step of a draft write says about an answer. The template is compared whole, then read here. */
function draftResult(step, answer) {
  const id = step.replace("_page", "_result");
  assert.match(parts[id].template, /#\}\{% if ok == false or success == false %\}refused\{% else %\}saved\{% endif %\}$/);
  const values = { ...Object.fromEntries(parts[id].inputs.map(i => [i.title, i.default])),
    ...Object.fromEntries(Object.entries(inputsFor(id, { [step]: answer })).filter(([, v]) => v !== undefined)) };
  return values.ok === false || values.success === false ? "refused" : "saved";
}

/** The sentence of the refused write: the update's own when the update was refused, else that of the later write. */
function refusalSentence(sources) {
  assert.match(parts.write_refusal.template,
    /#\}\{% if update_check == "refused" %\}\{\{ update_message or "" \}\}\{% else %\}\{\{ publish_message or "" \}\}\{\{ public_message or "" \}\}\{% endif %\}$/);
  const v = inputsFor("write_refusal", { update_result: {}, update_page: {}, publish_page: {}, change_public_page: {}, ...sources });
  return v.update_check === "refused" ? (v.update_message ?? "") : (v.publish_message ?? "") + (v.public_message ?? "");
}

test("a draft write that states a refusal ends the run before anything goes public", () => {
  const refusals = [{ ok: false, message: "Rejected" }, { success: false, message: "Rejected" }];
  const answers = [{}, { ok: null, success: null, message: null }, { message: "Saved" }, { ok: true }, { success: true, message: "Saved" }];
  for (const [step, next] of [["update_page", "publish_branch"], ["publish_page", "emit_output"]]) {
    const branch = step.replace("_page", "_result_branch");
    assert.deepEqual(parts[step].outputs.map(o => [o.title, o.default]), [["ok", true], ["success", true], ["message", ""]]);
    for (const answer of answers) assert.equal(nextNode(branch, draftResult(step, answer)), next);
    for (const answer of refusals) assert.equal(nextNode(branch, draftResult(step, answer)), "write_refusal");
    assert.equal(nextNode(branch, ""), "write_refusal", "no verdict is no saved draft");
  }
  assert.equal(refusalSentence({ update_result: { output: "refused" }, update_page: { message: "Rejected" } }), "Rejected");
  assert.equal(refusalSentence({ update_result: { output: "saved" }, update_page: { message: "Saved" }, publish_page: { message: "Rejected" } }),
    "Rejected", "the words of the saved update are not the reason");
  const both = { ...base, nodeStatus: "draft", publish: true, proposedFields: [{ field: "title", value: "New" }] };
  const { nodeId, instanceId, cinatra_run_id, proposedFields, publish, ...read_node } = both;
  const result = extract(renderWrap(inputsFor("proposal_check_wrap", { start: { nodeId, instanceId, cinatra_run_id }, read_node,
    compose_change: { proposedFields, publish }, read_binding: readBinding(both) })), check);
  const path = walk(result, both, { update_result: "refused" });
  assert.ok(path.includes("update_page"));
  assert.equal(path.includes("publish_page"), false);
  assert.equal(path.at(-1), "write_refused");
});

function walk(proposal_check, { nodeStatus, proposedFields } = {}, said = {}) {
  const road = nodeStatus === "published" && proposedFields.length ? "public" : "other";
  const path = [];
  let id = oas.start_node.$component_ref;
  while (id !== "end") {
    assert.ok(!path.includes(id));
    path.push(id);
    if (parts[id].mapping) {
      id = nextNode(id, inputsFor(id, { proposal_check, public_change_road: { output: road }, public_result: { output: "saved" },
        update_result: { output: said.update_result ?? "saved" }, publish_result: { output: "saved" } }).verdict);
    } else {
      const edges = oas.control_flow_connections.filter(e => e.from_node.$component_ref === id);
      assert.equal(edges.length, 1);
      id = edges[0].to_node.$component_ref;
    }
  }
  return path;
}

for (const [nodeStatus, changed, publish, writes] of [
  ["draft", false, false, []],
  ["draft", false, true, ["publish_page"]],
  ["draft", true, false, ["update_page"]],
  ["draft", true, true, ["update_page", "publish_page"]],
  ["published", false, false, []],
  ["published", false, true, []],
  ["published", true, false, ["change_public_page"]],
  ["published", true, true, ["change_public_page"]],
]) {
  for (const refused of [false, true]) {
    test(JSON.stringify({ nodeStatus, changed, publish, refused }), () => {
      const input = { ...base, nodeStatus, publish, nodeId: "003",
        proposedFields: changed ? [title] : [], error: { code: refused ? "failed" : "" } };
      const result = extract(renderWrap(withBinding(input)));
      const path = walk(result, input);
      assert.equal(path.includes("read_binding"), nodeStatus === "published" && changed);
      const expected = refused ? [] : writes;
      assert.deepEqual(path.filter(id => ["update_page", "publish_page", "change_public_page"].includes(id)), expected);
      assert.equal(path.includes("page_review_gate"), expected.length > 0);
      assert.equal(path.includes("file_page"), expected.length > 0);
      assert.equal(path.includes("proposal_refuse_run"), refused);
      assert.equal(path.at(-1), refused ? "proposal_refused" : "emit_output");
      assert.equal(result.publishAfter, expected.length === 2 ? "yes" : "no");
      assert.equal(result.nodeId, "3");
      assert.equal(result.pages.length, expected.length ? 1 : 0);
      if (!changed && expected.length) assert.deepEqual(
        JSON.parse(result.pages[0].content).excerpts.map(({ region, published, proposed }) => [region, published, proposed]),
        [["title", "", "Old"], ["body", "", "Old"], ["field_note", "", "Old"]],
        "a draft that only goes public is filed with its whole text");
      if (refused) return;
      const changes = changed ? [{ field: "title", before: "Old", after: "New" }] : [];
      for (const id of ["emit_output", "end"]) {
        const ports = id === "end" ? parts.end.outputs : parts.emit_output.inputs;
        const values = { ...Object.fromEntries(ports.map(i => [i.title, i.default])),
          ...inputsFor(id, { proposal_check: result }) };
        assert.deepEqual(values, { nodeId: "3", changes, reason: "" });
        if (id === "emit_output") assert.deepEqual(JSON.parse(renderMessage(parts[id], values)), values);
      }
    });
  }
}

test("only boolean true permits publishing", () => {
  for (const publish of ["true", null, undefined]) {
    for (const proposedFields of [[], [title]]) {
      const result = extract(JSON.stringify({ ...base, binding: {}, pageFields: {}, nodeStatus: "draft", proposedFields, publish }));
      assert.equal(result.verdict, proposedFields.length ? "write" : "no_change");
      assert.equal(result.publishAfter, "no");
      assert.ok(!walk(result).includes("publish_page"));
    }
  }
  assert.equal(nextNode("write_branch", ""), "proposal_refuse_run");
});

test("size counts only the inputs of the chosen write", () => {
  const huge = "x".repeat(70000);
  const draft = { ...base, nodeStatus: "draft", title: huge, binding: {}, pageFields: {} };
  assert.equal(extract(renderWrap(draft)).writeStep, "update");
  assert.equal(extract(renderWrap({ ...draft, proposedFields: [{ ...title, value: huge + "!" }] })).refusal, large.refusal);
  assert.equal(extract(renderWrap({ ...draft, proposedFields: [], publish: true, instanceId: huge })).refusal, large.refusal);
});
