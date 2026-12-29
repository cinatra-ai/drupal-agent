import { test } from "node:test";
import assert from "node:assert/strict";
import { oas, parts, inputsFor, renderWrap, extract, nextNode, renderMessage, itemsOf } from "./flow-helpers.mjs";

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

/** A page that holds `fields`, as the check gets it. */
const held = (fields) => ({ pageFields: fields, storedFields: itemsOf(fields) });
/** What the read of the binding answers for the page of `input`. */
function readBinding({ nodeId, instanceId, nodeLanguage, nodeStatus, title, body, fieldValues }) {
  const fields = { title, body, ...Object.fromEntries((Array.isArray(fieldValues) ? fieldValues : []).filter(Boolean).map(f => [f.field, f.value])) };
  return JSON.parse(JSON.stringify({
    binding: { instanceId, target: address, nid: Number(nodeId), language: nodeLanguage, published: nodeStatus === "published",
      expected_default_revision_id: 10, expected_latest_revision_id: 10, expected_changed: 1700000000,
      workflow_fingerprint: "a".repeat(64), preimage_fingerprint: "c".repeat(64) },
    fields, stored_fields: itemsOf(fields),
  }));
}
const withBinding = (input) => {
  const { binding, fields, stored_fields } = readBinding(input);
  return { ...input, binding, pageFields: fields, storedFields: stored_fields };
};

/** Why a run changes nothing. */
const UNCHANGED = "No change was made: the page already has what was asked for, or the request is too vague or names nothing that this agent can change.";

function accepts(fields) {
  return { verdict: fields.length ? "write" : "no_change", refusal: fields.length ? "" : UNCHANGED, fields };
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
const spaced = refuses("This change touches a field in more than one line, or changes its line breaks or white space, which the review cannot show. Nothing was saved.");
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
  ["title", "empty first line", { proposedFields: [multiline] }, spaced],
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
  ["title", "white space only change", { title: "A B", proposedFields: [{ ...title, value: "A  B" }] }, spaced],
  ["title", "surrounding spaces", { proposedFields: [{ ...title, value: " Old " }] }, spaced],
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
      ["white space", field === "body" ? " \t\n" : " \t\u00a0", refuses("This page holds an invisible character in its text. The agent changes only plain text, so nothing was saved."), empty],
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
  ["proposedFields", "draft change without language", { nodeStatus: "draft", nodeLanguage: null }, language],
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
    assert.deepEqual(JSON.parse(result.expectedBindingJson), sources.read_binding.binding);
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
    if (output.title === "pageTitle") continue;
    assert.ok(check.output_values[output.title].startsWith(prefix));
  }
});

test("proposal text outside JSON leaves the refusal defaults", () => {
  const result = extract("invalid", check, true);
  assert.deepEqual(result, { verdict: "", refusal: malformed.refusal, writeStep: "",
    instanceId: "", nodeId: "", fieldsJson: "", expectedBindingJson: "", pageTitle: "", pages: [], changes: [] });
  assert.equal(nextNode("proposal_branch", result.verdict), "proposal_refuse_run");
  assert.deepEqual(parts.proposal_branch.mapping, { write: "write", no_change: "no_change" });
  assert.equal(check.retry, false);
  assert.deepEqual(inputsFor(check.id, { proposal_check_wrap: { output: "invalid" } }), { text: "invalid" });
  assert.deepEqual(inputsFor("proposal_branch", { proposal_check: result }), { verdict: "" });
  assert.equal(parts.proposal_refuse_run.data.input.sentence, "{{ sentence }}");
  assert.equal(parts.proposal_refuse_run.inputs.find(i => i.title === "sentence").default, malformed.refusal);
  assert.equal(parts.proposal_refused.inputs.find(i => i.title === "reason").default, malformed.refusal);
});

test("a page is changed only from the state that was read with the binding", () => {
  for (const nodeStatus of ["published", "draft"]) {
    const good = withBinding({ ...base, nodeStatus });
    const answer = (patch) => extract(renderWrap({ ...good, ...patch }));
    assert.equal(answer({}).writeStep, nodeStatus === "published" ? "public" : "update");
    assert.equal(answer({ publish: true }).writeStep, "public");
    for (const [label, patch] of Object.entries({
      "no binding": { binding: {} },
      "another page": { binding: { ...good.binding, nid: 4 } },
      "another site": { binding: { ...good.binding, instanceId: "other" } },
      "another language": { binding: { ...good.binding, language: "de" } },
      "a page whose status changed": { binding: { ...good.binding, published: nodeStatus !== "published" } },
      "a value that differs from the one the review shows as before": { pageFields: { ...good.pageFields, title: "Saved meanwhile" } },
      "a value that the model read and the site does not store": held({ ...good.pageFields, title: "Saved meanwhile" }),
      "a field the site did not return": { pageFields: { body: "Old" } },
      "a field with parts of its own": { pageFields: { ...good.pageFields, title: [{ value: "Old", extra: "x" }] } },
    })) {
      const result = answer(patch);
      assert.equal(result.verdict, "refused", label);
      assert.equal(result.refusal, read.refusal, label);
      assert.deepEqual(result.pages, [], label);
    }
    // A field that the change leaves alone may differ in form.
    assert.equal(answer(held({ ...good.pageFields, field_note: [{ uri: "x" }] })).verdict, "write");
    const numbers = { fieldValues: [{ field: "field_count", value: "3" }], proposedFields: [{ field: "field_count", value: "4" }] };
    assert.equal(answer({ ...numbers, ...held({ field_count: 3 }) }).verdict, "write", "a stored number is read as its text");
  }
});

test("the composer hands over every request, and the check decides", () => {
  const { system } = parts.compose_change.data;
  // A value that the page already has, something the read did not return, and a vague request.
  assert.match(system, /into an item of `proposedFields`, also when the field already holds the requested value/);
  assert.match(system, /did not return, for example a picture, a tag or the author, return an item with that field's name/);
  assert.match(system, /A request to publish this page is never an item: only `publish` says it\./);
  assert.match(system, /too vague to translate into a concrete field change safely, never guess \(Rule 1\): return no item at all and set `publish` to false/);
  assert.doesNotMatch(system, /needs no change|no field needs a change|use only `title`/);
  for (const nodeStatus of ["published", "draft"]) for (const publish of [true, false]) for (const field of ["field_image", "author"]) {
    for (const beside of [[], [title]]) {
      const proposedFields = [...beside, { field, value: "Another one" }];
      refused(extract(renderWrap(withBinding({ ...base, nodeStatus, publish, proposedFields }))), malformed.refusal, `${nodeStatus} ${publish} ${field}`);
    }
  }
});

test("a requested value counts as already there only when the site stores it", () => {
  const same = [{ field: "title", value: "Old" }];
  for (const nodeStatus of ["published", "draft"]) for (const publish of [true, false]) {
    const good = withBinding({ ...base, nodeStatus, publish, proposedFields: same });
    const answer = (patch = {}) => extract(renderWrap({ ...good, ...patch })), label = `${nodeStatus} ${publish}`;
    const release = nodeStatus === "draft" && publish;
    assert.deepEqual([answer().verdict, answer().writeStep, answer().refusal], release ? ["write", "publish", ""] : ["no_change", "", UNCHANGED], label);
    const later = held({ ...good.pageFields, title: "Saved meanwhile" }), other = { ...good.pageFields };
    delete other.title;
    for (const patch of [later, { ...later, proposedFields: [...same, { field: "field_note", value: "New" }] }, held(other)]) {
      refused(answer(patch), read.refusal, label);
    }
    // The answer that nothing is to be changed needs the page's status too.
    for (const proposedFields of [same, []]) {
      for (const patch of [{ binding: { ...good.binding, published: nodeStatus === "draft" } }, { binding: null }, { pageFields: null }]) {
        refused(answer({ proposedFields, ...patch }), read.refusal, label);
      }
    }
  }
});

test("a draft that goes public is reviewed with every stored field that has text, also one the model left out", () => {
  const good = withBinding({ ...base, nodeStatus: "draft", publish: true, fieldValues: [] });
  const stored = { ...good.pageFields, body: "<p>Stored</p>", field_note: "Confidential", field_count: 3,
    field_empty: [], field_image: [{ target_id: 5, alt: "Door" }], promote: "1", sticky: "0" };
  const shown = (result) => JSON.parse(result.pages[0].content).excerpts.map(e => [e.region, e.published, e.proposed]);
  const rest = [["body", "", "Stored"], ["field_count", "", "3"], ["field_note", "", "Confidential"]];
  const unchanged = extract(renderWrap({ ...good, body: "", missingFields: ["body"], proposedFields: [], ...held(stored) }));
  assert.equal(unchanged.writeStep, "publish");
  assert.deepEqual(shown(unchanged), [["title", "", "Old"], ...rest]);
  const changed = extract(renderWrap({ ...good, proposedFields: [title], ...held(stored) }));
  assert.equal(changed.writeStep, "public");
  assert.deepEqual(shown(changed), [["title", "", "New"], ...rest]);
  for (const pageFields of [{}, { body: "Stored" }]) {
    for (const proposedFields of [[], [title]]) {
      assert.equal(extract(renderWrap({ ...good, proposedFields, ...held(pageFields) })).refusal, read.refusal);
    }
  }
});

const WRITES = ["update_page", "change_public_page", "publish_page"];
const PORTS = { update_page: "update", change_public_page: "public", publish_page: "publish" };

/** Which answer the result step asks about: the template is compared whole. How the flow engine converts an answer is not run here. */
function writeResult(step, answer) {
  assert.match(parts.write_result.template,
    /#\}\{% if update_ok is true or public_ok is true or publish_ok is true %\}saved\{% else %\}refused\{% endif %\}$/);
  const others = Object.fromEntries(WRITES.map(id => [id, {}]));
  const values = inputsFor("write_result", { ...others, [step]: answer });
  return Object.values(values).some(ok => ok === true) ? "saved" : "refused";
}

test("the page is read with its binding before the check, on every run", () => {
  const steps = walk({ verdict: "write", writeStep: "update" });
  assert.deepEqual(steps.slice(0, 5), ["start", "read_node", "compose_change", "read_binding", "proposal_check_wrap"]);
  assert.deepEqual(inputsFor("read_binding", { start: { nodeId: "3", instanceId: "site", cinatra_run_id: "run" } }),
    { instanceId: "site", nodeId: "3", agent_run_id: "run" });
});

/** The sentence of the refusal step for its three inputs: the first message with words, or else the step's own. */
function writeRefusal(values) {
  const { template } = parts.write_refusal;
  assert.match(template, /#\}\{\{ (?:\(\w+_message or ""\) \| trim or ){3}"[^"]+" \}\}$/);
  const [, names, own] = template.match(/#\}\{\{ (.*) or "([^"]+)" \}\}$/);
  return [...names.matchAll(/\((\w+) or ""\)/g)].map(([, name]) => (values[name] ?? "").trim()).find(Boolean) ?? own;
}

test("only a write that states its success is a saved page, and the site's sentence ends every other run", () => {
  assert.equal(nextNode("write_result_branch", "saved"), "emit_output");
  for (const other of ["refused", ""]) assert.equal(nextNode("write_result_branch", other), "write_refusal");
  assert.equal(parts.write_refuse_run.data.tool, "run_refuse");
  const unverified = "It could not be verified that the page was saved. Look at the page before you try again.";
  assert.equal(parts.write_refuse_run.inputs.find(i => i.title === "sentence").default, unverified);
  assert.equal(parts.write_refused.inputs.find(i => i.title === "reason").default, unverified);
  for (const step of WRITES) {
    assert.deepEqual(parts[step].outputs.map(o => [o.title, o.default]), [["ok", false], ["message", ""]], step);
    assert.equal(writeResult(step, { ok: true }), "saved", step);
    for (const answer of [{ ok: false, message: "The page changed." }, { ok: null }, { ok: "true" }, {}, { message: "Saved" }]) {
      assert.equal(writeResult(step, answer), "refused", `${step} ${JSON.stringify(answer)}`);
    }
    const others = Object.fromEntries(WRITES.map(id => [id, {}]));
    // The sentence that the person reads, up to the final message.
    for (const [answer, sentence] of [
      [{ ok: false, message: "The page changed." }, "The page changed."], [{ ok: false }, unverified], [{ ok: false, message: "" }, unverified],
      [{ ok: false, message: " \n" }, unverified], [{ ok: false, message: null }, unverified], [{}, unverified],
    ]) {
      const output = writeRefusal(inputsFor("write_refusal", { ...others, [step]: answer })), sources = { start: { nodeId: "3", cinatra_run_id: "run" }, write_refusal: { output } };
      assert.equal(inputsFor("write_refuse_run", sources).sentence, sentence, `${step} ${JSON.stringify(answer)}`);
      assert.deepEqual(JSON.parse(renderMessage(parts.write_refused, inputsFor("write_refused", sources))), { nodeId: "3", changes: [], reason: sentence });
    }
    assert.deepEqual(inputsFor("write_refusal", { ...others, [step]: { message: "The page changed." } }),
      { update_message: "", public_message: "", publish_message: "", [PORTS[step] + "_message"]: "The page changed." });
  }
  assert.deepEqual(inputsFor("write_refuse_run", { start: { cinatra_run_id: "run" }, write_refusal: { output: "The page changed." } }),
    { sentence: "The page changed.", cinatra_run_id: "run" });
  const path = walk({ verdict: "write", writeStep: "update" }, "refused");
  assert.equal(path.at(-1), "write_refused");
  assert.equal(path.includes("emit_output"), false);
});

const HIDDEN = "This change contains something that cannot be shown for review, so nothing was saved.";
const page = (what, done = "change") => `This page holds ${what} in its text. ${done === "publish" ? "The agent did not publish it. Nothing was saved." : "The agent changes only plain text, so nothing was saved."}`;
const text = (what) => `The changed text would hold ${what}, so nothing was saved.`;
const rows = (result) => JSON.parse(result.pages[0].content).excerpts.map(e => [e.kind, e.published, e.proposed]);
/** The check's answer for a page with the body `before` and a proposed body `after`; null: no change is proposed. */
const bodyChange = (before, after, patch = {}) => extract(renderWrap(withBinding({ ...base, body: before,
  proposedFields: after === null ? [] : [{ field: "body", value: after }], ...patch })));
const PUBLISH = { nodeStatus: "draft", publish: true }, DRAFT = { nodeStatus: "draft" };
const refused = (result, refusal, label) => {
  assert.equal(result.verdict, "refused", label);
  assert.equal(result.refusal, refusal, label);
  assert.equal(result.writeStep, "", label);
  assert.deepEqual(result.pages, [], label);
};

// What a text may not hold, in public or in a draft, because the review shows only words: the body, and what the refusal calls it.
const LIST = "a list or a quote of an unusual form", EMPTY = "an empty paragraph, heading or list item";
const NOT_WORDS = [
  ["a link", "<p>Read <a href='/a'>the plan</a>.</p>"],
  ["a link", "<p>A</p><a href='/a'><p>B</p></a>"],
  ["a link", "<P><A HREF='/a'>B</A></P>"],
  ["a picture", "<p>A</p><p><img src='/a.png' alt='Door'></p>"],
  ["a picture", "<p>A <img src='/a'> B</p>"],
  ["a picture", "<p>A</p><drupal-media data-id='1'></drupal-media>"],
  ["a picture", "<p>A</p><img src='/a.png'"],
  ["a table", "<table><tr><td><p>A</p></td></tr></table>"],
  ["a line break", "<p>A<br>B</p>"],
  ["a dividing line", "<p>A</p><hr/>"],
  ["a script", "<p>A</p><script>x('<p>y</p>')</script>"],
  ["a style", "<style>p { color: red }</style><p>A</p>"],
  ["embedded media", "<p>A</p><iframe src='/a'></iframe>"],
  ["formatted words", "<p>A <u>b</u></p>"],
  ["formatted words", "<p>A <strong><em>b</em></strong></p>"],
  ["formatted words", "<p>A <strong>b</p>"],
  ["formatted words", "<strong>A</strong>"],
  ["formatted words", "<p>A <b><a href='/a'>b</a></b></p>"],
  ["a character that is written as a code", "<p>A <b>b &amp; c</b></p>"],
  ["an invisible character", "<p>A <b>b\u200b</b></p>"],
  ["an element that the review cannot show", "<p>A <kbd>b</kbd></p>"],
  ["formatted words", "<p>A <strong class='x'>b</strong></p>"],
  ["formatted words", "<p><span><span>A</span>B</span></p>"],
  ["formatted words", "Use the <code> element"],
  ["a comment", "<!-- note --><p>A</p>"],
  ["a comment", "<p>A</p><!-- <p>y</p> -->"],
  ["a paragraph of an unusual form", "<p class='wide'>A</p>"],
  ["a paragraph of an unusual form", "<p>A"],
  ["a paragraph of an unusual form", "<p>A</p></p>"],
  ["a paragraph of an unusual form", "<P>A</P>"],
  ["a heading of an unusual form", "<h2>A</h3>"],
  [LIST, "<ul class='x'><li>A</li></ul>"],
  [LIST, "<li>A</li>"],
  [LIST, "<ul></ul><p>A</p>"],
  [LIST, "<ul><li>A</li>"],
  [LIST, "<ul><li>A</li></ul><ul><li>B</li></ul>"],
  [LIST, "<ul><p>A</p></ul>"],
  [LIST, "<ol start='3'><li>A</li></ol>"],
  [LIST, "<ol><li>A</li></ul>"],
  [LIST, "<ol></ol>"],
  [LIST, "<ol><li>A</li></ol><ol><li>B</li></ol>"],
  [LIST, "<ol><li>A</li></ol><ul><li>B</li></ul>"],
  [LIST, "<ul><li>A</li><ol><li>B</li></ol></ul>"],
  [LIST, "<blockquote><p>A</p>"],
  [LIST, "<p>A</p></blockquote>"],
  [LIST, "<blockquote></blockquote>"],
  [LIST, "<blockquote><blockquote><p>A</p></blockquote></blockquote>"],
  [LIST, "<blockquote cite='/a'><p>A</p></blockquote>"],
  ["an element that the review cannot show", "<div><p>A</p></div>"],
  ["an element that the review cannot show", "<custom-box></custom-box><p>A</p>"],
  ["an element that the review cannot show", "<p>A</p><TEXTAREA><p>y</p></TEXTAREA>"],
  ["an element that the review cannot show", "<p>1 < 2</p>"],
  ["an element that the review cannot show", "<![CDATA[ <p>A</p> ]]>"],
  ["words outside a paragraph", "<p>A</p>B"],
  ["words outside a paragraph", "A<p>B</p>"],
  ["words outside a paragraph", "<ul>A<li>B</li></ul>"],
  ["words outside a paragraph", "<ol><li>A</li>B</ol>"],
  ["a character that is written as a code", "<p>A &amp; B</p>"],
  ["a character that is written as a code", "<p>A</p><p>&nbsp;</p>"],
  ["a character that is written as a code", "<p>A</p>&#128;<p>B</p>"],
  ["a character that is written as a code", "A &amp; B"],
  ["an ampersand", "A & B"],
  ["an ampersand", "<p>Q&A</p>"],
  [EMPTY, "<p>A</p><p></p>"],
  [EMPTY, "<h2></h2><p>A</p>"],
  [EMPTY, "<ul><li>A</li><li> </li></ul>"],
  ["an invisible character", "<p>A</p><p>\u200b</p>"],
  ["an invisible character", "<p>\u200b</p>"],
  ...["\u00a0", "\u200d", "\u00ad", "\u202e", "\u2003", "\u3164", "\u2800", "\ufeff", "\u0080", "\u0007", "\ufe0f"].map(sign => ["an invisible character", `<p>A${sign}B</p>`]),
  ["an invisible character", "A\u200bB"],
  ["a line break", "One\ntwo"],
  ["unusual white space", "One  two"],
  ["unusual white space", " One"],
];
const PLAIN = "<h2>Old heading</h2>\n<p>Old words</p>\n<ul>\n<li>Old item</li>\n</ul>\n";

test("a text that holds more than words is not published and not changed, in public or in a draft", () => {
  for (const [what, body] of NOT_WORDS) {
    const label = JSON.stringify(body);
    for (const patch of [{}, DRAFT]) {
      refused(bodyChange(body, PLAIN, patch), page(what), label);
      refused(bodyChange(body, body + "<p>New</p>", patch), page(what), label);
      // A title in the same edit is not saved either. Alone it can change: the text stays.
      refused(bodyChange(body, null, { ...patch, proposedFields: [title, { field: "body", value: PLAIN }] }), page(what), label);
    }
    refused(bodyChange(body, null, PUBLISH), page(what, "publish"), label);
    refused(bodyChange(body, null, { ...PUBLISH, proposedFields: [title] }), page(what, "publish"), label);
    assert.equal(bodyChange(body, null, { proposedFields: [title] }).writeStep, "public", label);
    assert.equal(bodyChange(body, null, { ...DRAFT, proposedFields: [title] }).writeStep, "update", label);
    // The same text as the new one.
    refused(bodyChange("", body), text(what), label);
    refused(bodyChange("", body, PUBLISH), text(what), label);
    refused(bodyChange("", body, DRAFT), text(what), label);
  }
});

test("each change that an earlier review of this check found is refused or shown", () => {
  const picture = "<img src='/a'>";
  for (const [label, before, after, refusal] of [
    ["a picture moved inside its paragraph", `<p>A B ${picture} C</p>`, `<p>A ${picture} B C</p>`, page("a picture")],
    ["words in nested formatting", "<p><span><span>A</span>B</span></p>", "<p><span><span>A</span>C</span></p>", page("formatted words")],
    ["words that cross a picture", `<p>One two</p>${picture}`, `<p>One</p>${picture}<p>two</p>`, page("a picture")],
    ["words inside a link", "<a href='/a'><p>Old</p></a>", "<a href='/a'><p>New</p></a>", page("a link")],
    ["a sign that is written as a code", "A &amp; B", "A & B", page("a character that is written as a code")],
    ["other words inside the same link", "<p>A</p><a href='/a'><p>B</p></a><p>C</p>", "<a href='/a'><p>A</p><p>B</p></a><p>D</p>", page("a link")],
    ["tags beside a text without tags", "A & B", "A & B<p>New</p>", page("an ampersand")],
    ["a visible sign outside a paragraph", "<p>A</p>&#128;<p>B</p>", "<p>A</p><p>B</p>", page("a character that is written as a code")],
  ]) {
    for (const patch of [{}, DRAFT]) refused(bodyChange(before, after, patch), refusal, label);
    refused(bodyChange(before, null, PUBLISH), refusal.replace("The agent changes only plain text, so nothing was saved.", "The agent did not publish it. Nothing was saved."), label);
  }
  // A body of only an invisible sign is not empty.
  for (const patch of [{}, DRAFT]) refused(bodyChange("\u00a0", "<p>New</p>", patch), page("an invisible character"));
  // A field that the model left out is in the review as it is stored, with every tag.
  const good = withBinding({ ...base, ...PUBLISH, fieldValues: [], proposedFields: [], title: "" });
  const shown = extract(renderWrap({ ...good, ...held({ title: "", body: "<p>A</p>", field_note: "Contact <support>", field_other: "<support>" }) }));
  assert.deepEqual(rows(shown), [["paragraph", "", "A"], ["paragraph", "", "Contact <support>"], ["paragraph", "", "<support>"]]);
  // A draft with an invisible sign only, without a title and with one.
  for (const [name, body] of [["", "<p>\u200b</p>"], ["A title", "<p>\u200b</p>"], ["A title", "\u00a0"], ["A title", " \u2003\n"], ["A title", " \n"]]) {
    refused(extract(renderWrap({ ...good, title: name, ...held({ title: name, body }) })), page("an invisible character", "publish"), JSON.stringify(body));
  }
});

test("a public change between texts of plain words is shown word for word", () => {
  for (const [label, before, after, shown] of [
    ["words", PLAIN, PLAIN.replace("Old words", "New 'words' > \"others\"."), [["paragraph", "Old words", "New 'words' > \"others\"."]]],
    ["an item", PLAIN, PLAIN.replace("</li>", "</li>\n<li>New item</li>"), [["list-item", "", "New item"]]],
    ["a new list", "<p>A</p>", "<p>A</p><ul><li>B</li></ul>", [["list-item", "", "B"]]],
    ["a list that goes", "<p>A</p><ul><li>B</li></ul>", "<p>A</p>", [["list-item", "B", ""]]],
    ["words that leave a list, with other words", "<ul><li>A</li><li>B</li></ul>", "<ul><li>A</li></ul><p>C</p>", [["paragraph", "B", "C"]]],
    ["a paragraph that becomes a heading with other words", "<p>A</p><p>B</p>", "<h2>C</h2><p>B</p>", [["heading", "A", "C"]]],
    ["changes in two places", "<p>A</p><p>B</p><p>C</p>", "<p>D</p><p>B</p><p>E</p>", [["paragraph", "A", "D"], ["paragraph", "C", "E"]]],
    ["words on a line of their own", "<p>\nOne two\n</p>", "<p>\nOne three\n</p>", [["paragraph", "\nOne two\n", "\nOne three\n"]]],
    ["other scripts and an emoji", "<p>Grüße 你好</p>", "<p>Grüße 你好 \u{1F600}</p>", [["paragraph", "Grüße 你好", "Grüße 你好 \u{1F600}"]]],
    ["a text without any tag", "One", "One, two", [["paragraph", "One", "One, two"]]],
  ]) {
    const result = bodyChange(before, after);
    assert.equal(result.writeStep, "public", label);
    assert.deepEqual(rows(result), shown, label);
    assert.equal(bodyChange(before, after, PUBLISH).writeStep, "public", label);
    assert.deepEqual(rows(bodyChange(before, after, DRAFT)), shown, label);
  }
  const all = [["heading", "", "Old"], ["heading", "", "Old heading"], ["paragraph", "", "Old words"], ["list-item", "", "Old item"], ["paragraph", "", "Old"]];
  assert.deepEqual(rows(bodyChange(PLAIN, null, PUBLISH)), all);
  assert.equal(bodyChange("", "<p>A</p>").writeStep, "public");
});

test("a change in a place where the words stay the same is refused", () => {
  const same = "This page would change in a place where its words stay the same, which the review cannot show. Nothing was saved.";
  for (const [label, before, after] of [
    ["a paragraph that becomes a heading", "<p>A</p><p>B</p>", "<h2>A</h2><p>B</p>"],
    ["a heading of another level, beside other words", "<h2>A</h2><p>B</p>", "<h3>A</h3><p>C</p>"],
    ["words that leave a list", "<ul><li>A</li><li>B</li></ul>", "<ul><li>A</li></ul><p>B</p>"],
    ["white space, beside other words", "<p>A B</p><p>C</p>", "<p>A  B</p><p>D</p>"],
  ]) {
    for (const patch of [{}, DRAFT]) refused(bodyChange(before, after, patch), same, label);
    // A draft that goes public is shown as the whole page that it becomes.
    assert.equal(bodyChange(before, after, PUBLISH).writeStep, "public", label);
  }
  // Words that move to the next paragraph are shown.
  assert.deepEqual(rows(bodyChange("<p>A B</p><p>C</p>", "<p>A</p><p>B C</p>")), [["paragraph", "A B", "A"], ["paragraph", "C", "B C"]]);
});

test("tags in a body are shown as its form only when its text format makes them that", () => {
  const unread = "This page has tags in its text that the review cannot show in the text format of the page. Nothing was saved.";
  const inFormat = (format, before, after, patch = {}) => {
    const good = withBinding({ ...base, title: "T", body: before, fieldValues: [], proposedFields: after === null ? [] : [{ field: "body", value: after }], ...patch });
    return extract(renderWrap({ ...good, storedFields: { ...good.storedFields, body: [{ value: before, ...(format === undefined ? {} : { format }) }] } }));
  };
  const tags = ["<p>Old</p>", "<p>New</p>"], broken = ["<p>Old\nwords</p>", "<p>New\nwords</p>"];
  for (const format of ["plain_text", "my_format", "", null, undefined, "restricted_html", "content_format", "basic_html", "full_html"]) {
    const label = String(format), html = /^(basic|full)_html$|^content_format$/.test(label);
    for (const [[before, after], shown] of [[tags, html], [broken, format === "full_html"], [["<p>\nOld\n</p>\n<p>A</p>", "<p>\nNew\n</p>\n<p>A</p>"], html]]) {
      for (const patch of [{}, DRAFT, PUBLISH]) {
        const result = inFormat(format, before, after, patch);
        if (shown) assert.equal(result.verdict, "write", label); else refused(result, unread, label);
      }
      const release = inFormat(format, before, null, PUBLISH);
      if (shown) assert.equal(release.writeStep, "publish", label); else refused(release, unread, label);
    }
    // The list of tags of the other formats has no h1, so Drupal takes it out.
    for (const patch of [{}, DRAFT, PUBLISH]) {
      for (const [before, after] of [["<h1>Old</h1>", "<h1>New</h1>"], ["<p>A</p>", "<h1>New</h1><p>A</p>"], ["<h1>Old</h1><p>A</p>", "<p>A</p>"]]) {
        const result = inFormat(format, before, after, patch);
        if (format === "full_html") assert.equal(result.verdict, "write", label); else refused(result, unread, label);
      }
    }
    if (format !== "full_html") refused(inFormat(format, "<h1>Old</h1>", null, PUBLISH), unread, label);
    // Nor b and i. A line break at the edge of these tags can become a tag.
    for (const kept of ["<p>A <b>b</b></p>", "<p>A <i>b</i></p>", "<h2>A\n</h2>", "<h2>\nA</h2>", "<ul><li>\n\nA</li></ul>", "<ul><li>A\n</li></ul>", "<p><strong>\nA</strong></p>", "<p><em>A\n</em></p>"]) {
      const result = inFormat(format, `${kept}<p>Old</p>`, `${kept}<p>New</p>`);
      if (format === "full_html") assert.equal(result.verdict, "write", `${label} ${kept}`); else refused(result, unread, `${label} ${kept}`);
    }
    // The first text of an empty body counts too, and a text without tags is accepted in every format.
    if (!html) refused(inFormat(format, "", "<p>New</p>"), unread, label);
    assert.equal(inFormat(format, "Old", "New").verdict, "write", label);
    assert.equal(inFormat(format, "Old", null, PUBLISH).writeStep, "publish", label);
    // A change of only the title does not check the body.
    assert.equal(inFormat(format, "<p>Old</p>", null, { proposedFields: [title] }).verdict, "write", label);
  }
});

test("the line breaks and the white space of a field stay as they are when its words change", () => {
  const change = (before, after, patch = {}) => extract(renderWrap(withBinding({ ...base, title: "T", fieldValues: [{ ...note, value: before }], proposedFields: [{ ...note, value: after }], ...patch })));
  for (const [before, after] of [["One\nTwo\n", "One\nThree\n"], ["A  B", "A  C"], ["One\nTwo", "Other words\nTwo"], ["A B C", "D"]]) {
    for (const patch of [{}, DRAFT, PUBLISH]) assert.equal(change(before, after, patch).verdict, "write", JSON.stringify([before, after]));
  }
  for (const [before, after] of [["One two", "One\ntwo"], ["One\ntwo", "One two"], ["Note", "First\nSecond"], ["A\nB", "A\n\nC"], ["A\tB", "A C"], ["A", " B"], ["A", "B\n"],
    // The break moves between the words.
    ["a b\nc", "a\nb d"],
    // Two lines change.
    ["One\nTwo", "Three\nFour"]]) {
    for (const patch of [{}, DRAFT, PUBLISH]) refused(change(before, after, patch), spaced.refusal, JSON.stringify([before, after]));
  }
});

const only = (what) => `This page holds ${what} in its text, so the agent can only change the words of its plain parts. Nothing was saved.`;
const BOLD = "<p>Try <strong>this</strong> one, or <em>that</em>.</p>";
const RICH = `<h2>Tips</h2>\n<p>First</p>\n${BOLD}\n<blockquote>\nLoose words.\n</blockquote>\n<blockquote><p>Quoted</p></blockquote>\n<ol>\n<li>One</li>\n<li>Two</li>\n</ol>\n<p>Last</p>`;

test("on a page with formatted words, a quote or a numbered list, plain parts are replaced one for one", () => {
  for (const [label, from, to, shown] of [
    ["a paragraph", "First", "New", [["paragraph", "First", "New"]]],
    ["words in a quote", "Loose words.", "Other words.", [["paragraph", "\nLoose words.\n", "\nOther words.\n"]]],
    ["a paragraph in a quote", "Quoted", "New", [["paragraph", "Quoted", "New"]]],
    ["an item of the numbered list", "One", "New", [["list-item", "One", "New"]]],
  ]) {
    for (const patch of [{}, DRAFT]) {
      const result = bodyChange(RICH, RICH.replace(from, to), patch);
      assert.equal(result.writeStep, patch.nodeStatus ? "update" : "public", label);
      assert.deepEqual(rows(result), shown, label);
    }
    assert.equal(bodyChange(RICH, RICH.replace(from, to), PUBLISH).writeStep, "public", label);
  }
  // Two parts that trade their words are two changes, each at its own place.
  assert.deepEqual(rows(bodyChange(`<p>A</p>${BOLD}<p>B</p>`, `<p>B</p>${BOLD}<p>C</p>`)), [["paragraph", "A", "B"], ["paragraph", "B", "C"]]);
  assert.deepEqual(rows(bodyChange(RICH, null, PUBLISH)).map(row => row[2]),
    ["Old", "Tips", "First", "Try this one, or that.", "\nLoose words.\n", "Quoted", "One", "Two", "Last", "Old"]);
});

test("on such a page nothing else changes, in public or in a draft", () => {
  for (const [label, after, refusal] of [
    ["other words beside bold ones", RICH.replace(" one, or", " two, or"), only("formatted words")],
    ["another bold word", RICH.replace("<strong>this</strong> one", "this <strong>one</strong>"), only("formatted words")],
    ["bold that goes", RICH.replace(BOLD, "<p>Try this one, or that.</p>"), only("formatted words")],
    ["new bold", RICH.replace("<p>Last</p>", "<p><b>Last</b></p>"), only("formatted words")],
    ["a new paragraph", RICH + "<p>New</p>", only("formatted words")],
    ["a paragraph that goes", RICH.replace("<p>First</p>", ""), only("formatted words")],
    ["a paragraph that leaves a quote", RICH.replace("<blockquote><p>Quoted</p></blockquote>", "<p>Quoted</p>"), only("formatted words")],
    ["a paragraph that enters a quote", RICH.replace("<p>Last</p>", "").replace("<p>Quoted</p>", "<p>Quoted</p><p>Last</p>"), only("formatted words")],
    ["a paragraph that moves past bold words", RICH.replace(`<p>First</p>\n${BOLD}`, `${BOLD}\n<p>First</p>`), only("formatted words")],
    ["a paragraph that becomes a heading", RICH.replace("<p>Last</p>", "<h3>Last</h3>"), only("formatted words")],
    ["a bullet list from the numbered one", RICH.replace("<ol>", "<ul>").replace("</ol>", "</ul>"), only("formatted words")],
    ["a new quote", RICH + "<blockquote><p>New</p></blockquote>", only("formatted words")],
  ]) {
    for (const patch of [{}, DRAFT, PUBLISH]) refused(bodyChange(RICH, after, patch), refusal, label);
  }
  // Only the kind of the list changes, on a page with nothing else.
  const numbered = "<ol><li>A</li><li>B</li></ol>", bullets = "<ul><li>A</li><li>B</li></ul>";
  for (const patch of [{}, DRAFT, PUBLISH]) {
    refused(bodyChange(numbered, bullets, patch), only("a numbered list"), "to bullets");
    refused(bodyChange(bullets, numbered, patch), text("a numbered list"), "to numbers");
  }
  for (const patch of [{}, DRAFT, PUBLISH]) {
    refused(bodyChange("<blockquote><p>A</p><p>B</p></blockquote>", "<blockquote><p>A</p></blockquote><p>B</p>", patch), only("a quote"), "out of a quote");
    refused(bodyChange("<blockquote><p>A</p></blockquote><p>B</p>", "<blockquote><p>A</p><p>B</p></blockquote>", patch), only("a quote"), "into a quote");
    refused(bodyChange("<p>Old</p>", "\u00a0", patch), empty.refusal);
  }
  for (const [what, body] of [["formatted words", "<p><i>A</i></p>"], ["a quote", "<blockquote>A</blockquote>"], ["a numbered list", "<ol><li>A</li></ol>"]]) {
    for (const patch of [{}, DRAFT, PUBLISH]) refused(bodyChange("<p>B</p>", "<p>B</p>" + body, patch), text(what), what);
    for (const patch of [{}, DRAFT, PUBLISH]) {
      refused(bodyChange(body, body + "<p>B</p>", patch), only(what), what);
      refused(bodyChange(body, "<p>B</p>", patch), only(what), what);
    }
  }
});

test("a body change without a difference in words is refused, also in a draft", () => {
  for (const [before, after, refusal] of [
    ["<p>A</p><p>B</p>", "<p>A</p>\n\n<p>B</p>", HIDDEN],
    ["<p>A B</p>", "<p> A\nB </p>", HIDDEN],
    [RICH, RICH.replace("</p>\n<p>Try", "</p>\n\n<p>Try"), HIDDEN],
    [RICH, RICH.replace("Loose words.", "Loose  words."), HIDDEN],
    ["<p>A</p><p><b>x</b></p>", "<p>A</p>\n<p><b>x</b></p>", HIDDEN],
    ["<p>A B</p><ol><li>x</li></ol>", "<p>A  B</p><ol><li>x</li></ol>", HIDDEN],
    ["A", "<p>A</p>", page("words outside a paragraph")],
    ["<p>A</p>", "A", text("words outside a paragraph")],
    ["Hello", "<p>Hello new</p>", page("words outside a paragraph")],
  ]) for (const patch of [{}, DRAFT, PUBLISH]) refused(bodyChange(before, after, patch), refusal, before + after);
});

test("a draft with a part in which a paragraph can be mere text does not change", () => {
  for (const [what, part] of [
    ["a script", "<script>x('<p>Old</p>')</script>"], ["a script", "<SCRIPT>x('<p>Old</p>')</SCRIPT>"], ["a script", "<script>x('"],
    ["a style", "<style>/*<p>Old</p>*/</style>"], ["a comment", "<!-- <p>Old</p> -->"], ["a comment", "<!--><p>Old</p>-->"], ["a comment", "<!-- note -->"],
    ["embedded media", "<iframe><p>Old</p></iframe>"], ["embedded media", "<video><p>Old</p></video>"],
    ...["textarea", "title", "template", "noscript", "noembed", "noframes", "xmp", "plaintext", "select", "object", "svg", "math", "custom-box"]
      .map(tag => ["an element that the review cannot show", `<${tag}><p>Old</p></${tag}>`]),
    ["an element that the review cannot show", "<![CDATA[<p>Old</p>]]>"], ["an element that the review cannot show", "<?x <p>Old</p> ?>"],
    ["an element that the review cannot show", "</ <p>Old</p>>"], ["an element that the review cannot show", "1 < 2 <p>Old</p>"],
    ["a link", "<a title='<p>Old</p>'>x</a>"], ["a link", "<a title=\"<p>Old</p>\">x</a>"], ["a link", "<a x=a\"b y=\"c\" z=\"><p>Old</p>\">x</a>"],
    ["a link", "<a x='\"' y=\"'><p>Old</p>\">x</a>"], ["a picture", "<img alt=\"a > <p>Old</p>\">"], ["a link", "<a\u00a0title=x><p>Old</p></a>"], ["a link", "<a <p>Old</p>"],
  ]) {
    const before = `<p>Old</p>${part}<p>Old</p>`;
    // Only the paragraph beside it, only the text in it, and both.
    for (const after of [`<p>New</p>${part}<p>Old</p>`, `<p>Old</p>${part.replace("Old", "New")}<p>New</p>`, before.replaceAll("Old", "New")]) {
      refused(bodyChange(before, after, DRAFT), page(what), part);
    }
    // A title in the same edit is not saved either, and the sentence says so.
    const both = [title, { field: "body", value: `<p>New</p>${part}<p>Old</p>` }];
    refused(bodyChange(before, null, { ...DRAFT, proposedFields: both }), page(what), part);
    // Its title alone can change: the text stays.
    assert.equal(bodyChange(before, null, { ...DRAFT, proposedFields: [title] }).writeStep, "update", part);
  }
});

// How the site can store a field, and whether the review can show exactly that. `shown` is the text the read gives for it.
const UNFIT = "This page has a field that the review cannot show exactly as it is stored, so nothing was saved.";
const STORED = [
  // [the form, the stored parts, the text of the read, the text of the review or null when it cannot be shown]
  ["one text", [{ value: "One" }], "One", "One"],
  ["one text with the name of its format", [{ value: "One", format: "basic_html" }], "One", "One"],
  ["an empty summary", [{ value: "One", summary: "", format: "basic_html" }], "One", "One"],
  ["no summary", [{ value: "One", summary: null, format: null }], "One", "One"],
  ["a number", [{ value: 3 }], 3, "3"],
  ["a switch", [{ value: false }], false, "false"],
  ["an empty text", [{ value: "" }], "", ""],
  ["an empty value", [{ value: null }], null, ""],
  ["a summary with words", [{ value: "One", summary: "Hidden", format: "basic_html" }], "One", null],
  ["a summary of white space", [{ value: "One", summary: " \n" }], "One", null],
  ["a second member", [{ value: "One", end_value: "Two" }], "One", null],
  ["an empty second member", [{ value: "One", end_value: null }], "One", null],
  ["two values", [{ value: "One" }, { value: "Two" }], [{ value: "One" }, { value: "Two" }], null],
  ["the same value twice", [{ value: "One" }, { value: "One" }], [{ value: "One" }, { value: "One" }], null],
  ["a value beside a reference", [{ value: "One" }, { target_id: 5 }], [{ value: "One" }, { target_id: 5 }], null],
  ["a value that is a list", [{ value: ["One"] }], ["One"], null],
  ["a value that is an object", [{ value: { a: "One" } }], { a: "One" }, null],
  ["a format that is an object", [{ value: "One", format: { a: "Two" } }], "One", null],
  ["a part without any member", [{}], [{}], null],
];

test("a field is changed or published only when its stored parts are exactly the text of the review", () => {
  const good = withBinding({ ...base, fieldValues: [] });
  const shown = (result) => JSON.parse(result.pages[0].content).excerpts.filter(e => e.region === "field_x").map(e => [e.published, e.proposed]);
  for (const [form, parts, value, words] of STORED) {
    const site = { pageFields: { ...good.pageFields, field_x: value }, storedFields: { ...good.storedFields, field_x: parts } };
    // Published with the page, alone and beside another change.
    for (const proposedFields of [[], [title]]) {
      const result = extract(renderWrap({ ...good, ...site, ...PUBLISH, binding: { ...good.binding, published: false }, proposedFields }));
      if (words === null) refused(result, UNFIT, form);
      else assert.deepEqual(shown(result), words === "" ? [] : [["", words]], form);
    }
    // Changed, on a public page and in a draft. The model reports the text that it read.
    for (const nodeStatus of ["published", "draft"]) {
      const page = { ...good, ...site, nodeStatus, binding: { ...good.binding, published: nodeStatus === "published" } };
      const result = extract(renderWrap({ ...page, fieldValues: [{ field: "field_x", value: words ?? "One" }], proposedFields: [{ field: "field_x", value: "New" }] }));
      if (words === null) refused(result, UNFIT, form);
      else assert.deepEqual(shown(result), [[words, "New"]], form);
      // A change of the title does not touch the field.
      assert.equal(extract(renderWrap({ ...page, proposedFields: [title] })).verdict, "write", form);
    }
  }
});

test("a field without a value in its parts is not in the review, and the agent does not write to it", () => {
  const good = withBinding({ ...base, fieldValues: [] });
  for (const parts of [[], [{ target_id: 5 }], [{ target_id: 5, alt: "Door" }, { target_id: 6 }], [{ uri: "internal:/a", title: "More" }]]) {
    const site = held({ ...good.pageFields, field_x: parts });
    const release = extract(renderWrap({ ...good, ...site, ...PUBLISH, binding: { ...good.binding, published: false }, proposedFields: [] }));
    assert.equal(release.writeStep, "publish");
    assert.ok(!release.pages[0].content.includes("field_x"));
    for (const reported of ["", "5"]) {
      const result = extract(renderWrap({ ...good, ...site, fieldValues: [{ field: "field_x", value: reported }], proposedFields: [{ field: "field_x", value: "7" }] }));
      refused(result, UNFIT, JSON.stringify(parts));
    }
  }
  // The names of these two do not start with field_, so no change can name them.
  for (const field of ["promote", "sticky"]) {
    assert.equal(extract(renderWrap({ ...good, ...held({ ...good.pageFields, [field]: "1" }), proposedFields: [{ field, value: "0" }] })).refusal, malformed.refusal);
  }
});

test("the read and its stored parts must agree", () => {
  const good = withBinding({ ...base, ...PUBLISH, body: "<p>Old</p>", fieldValues: [] });
  for (const proposedFields of [[], [title], [{ field: "body", value: "<p>New</p>" }]]) {
    for (const field of ["title", "body"]) for (const parts of ["x", null, [], [null], ["x"], [["x"]], [{}], [{ value: "Other" }], [{ target_id: 5 }]]) {
      assert.equal(extract(renderWrap({ ...good, storedFields: { ...good.storedFields, [field]: parts }, proposedFields })).refusal, read.refusal, `${field} ${JSON.stringify(parts)}`);
    }
    for (const storedFields of [{}, null, "x", { title: good.storedFields.title }]) assert.equal(extract(renderWrap({ ...good, storedFields, proposedFields })).refusal, read.refusal);
  }
});

test("each of the nine changes that the reviews of the earlier version found is refused", () => {
  const draft = (before, after) => bodyChange(before, after, DRAFT);
  const site = (fields, stored, patch) => { const good = withBinding({ ...base, ...patch, fieldValues: [] });
    return extract(renderWrap({ ...good, pageFields: { ...good.pageFields, ...fields }, storedFields: { ...good.storedFields, ...stored } })); };
  const release = { ...PUBLISH, proposedFields: [] };
  const unseen = page("an invisible character");
  for (const [label, result, refusal] of [
    ["1.1 the space before a link", draft("<p>Read <a href='/a'>more</a></p><p>A</p>", "<p>Read<a href='/a'>more</a></p><p>B</p>"), page("a link")],
    ["1.2 a body without stored parts", site({ body: "<p>A</p>" }, { body: [] }, release), read.refusal],
    ["1.3 words in a script", draft("<script>x('<p>Old</p>')</script>", "<script>x('<p>New</p>')</script>"), page("a script")],
    ["2.1 a paragraph that enters a link", draft("<p>A</p><a href='/a'><p>B</p></a><p>C</p>", "<a href='/a'><p>A</p><p>B</p></a><p>D</p>"), page("a link")],
    ["2.2 a tag in a text without tags", draft("A & B", "A & B<p>New</p>"), page("an ampersand")],
    ["2.3 a body of one invisible sign", bodyChange("\u00a0", null, PUBLISH), page("an invisible character", "publish")],
    ["3.1 a second value", site({ field_note: "One" }, { field_note: [{ value: "One" }, { value: "Two" }] }, release), read.refusal],
    ["3.1 a second value, as the connector gives it", site(...Array(2).fill({ field_note: [{ value: "One" }, { value: "Two" }] }), release), UNFIT],
    ["3.2 a body with an empty part", site({ body: "<p>A</p>" }, { body: [{}] }, release), read.refusal],
    ...[{}, DRAFT, PUBLISH].flatMap(patch => [
      ["3.3 an invisible title", extract(renderWrap(withBinding({ ...base, ...patch, title: "\u200b" }))), unseen],
      ["3.3 an invisible field", extract(renderWrap(withBinding({ ...base, ...patch, fieldValues: [{ ...note, value: "\u200b" }], proposedFields: [{ ...note, value: "New" }] }))), unseen],
    ]),
  ]) refused(result, refusal, label);
});

test("the title and every other field are reviewed exactly as they are stored, without anything taken out", () => {
  const shown = (result) => JSON.parse(result.pages[0].content).excerpts.map(e => [e.region, e.published, e.proposed]);
  const plain = "Contact <support> or call &amp; ask", html = "<p>One <a href='/a'>two</a></p>";
  for (const [field, value] of [["title", plain], ["title", html], ["field_note", plain], ["field_note", html], ["field_note", "<support>"]]) {
    const change = { ...base, proposedFields: [{ field, value }] };
    for (const patch of [{}, DRAFT]) {
      assert.deepEqual(shown(extract(renderWrap(withBinding({ ...change, ...patch })))), [[field, "Old", value]]);
      assert.deepEqual(shown(extract(renderWrap(withBinding({ ...base, ...patch, title: "T", fieldValues: [{ field: "field_note", value }],
        proposedFields: [{ field: "field_note", value: "New" }] })))), [["field_note", value, "New"]]);
    }
    const release = extract(renderWrap(withBinding({ ...change, ...PUBLISH })));
    assert.ok(shown(release).some(e => e[0] === field && e[1] === "" && e[2] === value));
  }
  // An invisible sign cannot be shown, so it is refused in each of them.
  for (const field of ["title", "field_note"]) {
    const odd = "A\u200bB", stored = field === "title" ? { title: odd } : { fieldValues: [{ field, value: odd }] };
    for (const patch of [{}, DRAFT, PUBLISH]) {
      refused(extract(renderWrap(withBinding({ ...base, ...patch, proposedFields: [{ field, value: odd }] }))), text("an invisible character"));
    }
    for (const patch of [{}, DRAFT]) {
      refused(extract(renderWrap(withBinding({ ...base, ...patch, ...stored, proposedFields: [{ field, value: "New" }] }))), page("an invisible character"));
    }
    refused(extract(renderWrap(withBinding({ ...base, ...PUBLISH, ...stored, proposedFields: [] }))), page("an invisible character", "publish"));
  }
});

test("the review names the page by the title that was read with the binding", () => {
  for (const patch of [{}, { nodeStatus: "draft" }, { nodeStatus: "draft", publish: true }, { nodeStatus: "draft", publish: true, proposedFields: [] }]) {
    const good = withBinding({ ...base, proposedFields: [{ field: "body", value: "New" }], ...patch });
    const answer = extract(renderWrap({ ...good, title: "Earlier", ...held({ ...good.pageFields, title: "Now" }) }));
    assert.equal(answer.pageTitle, "Now");
    assert.equal(answer.pages[0].title, "Now");
    const { page, excerpts } = JSON.parse(answer.pages[0].content);
    assert.equal(page.title, "Now");
    assert.ok(excerpts.every(e => e.region !== "title" || e.proposed === "Now"));
    // A site that returns no title leaves the name of the first read.
    if (patch.publish) continue;
    const { title: _, ...rest } = good.pageFields;
    const unnamed = extract(renderWrap({ ...good, ...held(rest) }));
    assert.deepEqual([unnamed.pageTitle, unnamed.pages[0].title], ["Old", "Old"]);
  }
});

function walk(proposal_check, result = "saved") {
  const path = [];
  let id = oas.start_node.$component_ref;
  while (id !== "end") {
    assert.ok(!path.includes(id));
    path.push(id);
    if (parts[id].mapping) {
      id = nextNode(id, inputsFor(id, { proposal_check, write_result: { output: result } }).verdict);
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
  ["draft", true, true, ["change_public_page"]],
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
      const path = walk(result);
      const expected = refused ? [] : writes;
      assert.deepEqual(path.filter(id => ["update_page", "publish_page", "change_public_page"].includes(id)), expected);
      assert.equal(path.includes("page_review_gate"), expected.length > 0);
      assert.equal(path.includes("file_page"), expected.length > 0);
      assert.equal(path.includes("proposal_refuse_run"), refused);
      assert.equal(path.at(-1), refused ? "proposal_refused" : "emit_output");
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
        assert.deepEqual(values, { nodeId: "3", changes, reason: expected.length ? "" : UNCHANGED });
        if (id === "emit_output") assert.deepEqual(JSON.parse(renderMessage(parts[id], values)), values);
      }
    });
  }
}

test("only boolean true permits publishing", () => {
  for (const publish of ["true", null, undefined]) {
    for (const proposedFields of [[], [title]]) {
      const result = extract(JSON.stringify({ ...withBinding({ ...base, nodeStatus: "draft" }), proposedFields, publish }));
      assert.equal(result.verdict, proposedFields.length ? "write" : "no_change");
      assert.equal(result.writeStep, proposedFields.length ? "update" : "");
    }
  }
  assert.equal(nextNode("write_branch", ""), "proposal_refuse_run");
});

test("size counts the inputs of the chosen write", () => {
  const huge = "x".repeat(70000);
  const draft = withBinding({ ...base, nodeStatus: "draft", title: huge });
  assert.equal(extract(renderWrap(draft)).writeStep, "update");
  assert.equal(extract(renderWrap({ ...draft, proposedFields: [{ ...title, value: huge + "!" }] })).refusal, large.refusal);
  assert.equal(extract(renderWrap(withBinding({ ...draft, proposedFields: [], publish: true, instanceId: huge }))).refusal, large.refusal);
});
