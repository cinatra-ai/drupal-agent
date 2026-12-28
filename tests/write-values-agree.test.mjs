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
function readBinding({ nodeId, instanceId, nodeLanguage, nodeStatus, title, body, fieldValues }) {
  return JSON.parse(JSON.stringify({
    binding: { instanceId, target: address, nid: Number(nodeId), language: nodeLanguage, published: nodeStatus === "published",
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
  }
});

test("a draft that goes public is reviewed with every stored field that has text, also one the model left out", () => {
  const good = withBinding({ ...base, nodeStatus: "draft", publish: true, fieldValues: [] });
  const stored = { ...good.pageFields, body: "<p>Stored</p>", field_note: "Confidential", field_count: 3, field_lines: [{ value: "One" }, { value: "Two" }],
    field_empty: [], field_image: [{ target_id: 5, alt: "Door" }], promote: "1", sticky: "0" };
  const shown = (result) => JSON.parse(result.pages[0].content).excerpts.map(e => [e.region, e.published, e.proposed]);
  const rest = [["body", "", "Stored"], ["field_count", "", "3"], ["field_lines", "", "One Two"], ["field_note", "", "Confidential"]];
  const unchanged = extract(renderWrap({ ...good, body: "", missingFields: ["body"], proposedFields: [], pageFields: stored }));
  assert.equal(unchanged.writeStep, "publish");
  assert.deepEqual(shown(unchanged), [["title", "", "Old"], ...rest]);
  const changed = extract(renderWrap({ ...good, proposedFields: [title], pageFields: stored }));
  assert.equal(changed.writeStep, "public");
  assert.deepEqual(shown(changed), [["title", "", "New"], ...rest]);
  for (const pageFields of [{}, { body: "Stored" }]) {
    for (const proposedFields of [[], [title]]) {
      assert.equal(extract(renderWrap({ ...good, proposedFields, pageFields })).refusal, read.refusal);
    }
  }
});

const WRITES = ["update_page", "change_public_page", "publish_page"];
const PORTS = { update_page: "update", change_public_page: "public", publish_page: "publish" };

/** What the result step says about one write's answer. The template is compared whole, then read here. */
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

test("only a write that states its success is a saved page, and the site's sentence ends every other run", () => {
  assert.equal(nextNode("write_result_branch", "saved"), "emit_output");
  for (const other of ["refused", ""]) assert.equal(nextNode("write_result_branch", other), "write_refusal");
  assert.equal(parts.write_refuse_run.data.tool, "run_refuse");
  assert.match(parts.write_refusal.template,
    /#\}\{\{ update_message or "" \}\}\{\{ public_message or "" \}\}\{\{ publish_message or "" \}\}$/);
  for (const step of WRITES) {
    assert.deepEqual(parts[step].outputs.map(o => [o.title, o.default]), [["ok", false], ["message", ""]], step);
    assert.equal(writeResult(step, { ok: true }), "saved", step);
    for (const answer of [{ ok: false, message: "The page changed." }, { ok: null }, { ok: "true" }, {}, { message: "Saved" }]) {
      assert.equal(writeResult(step, answer), "refused", `${step} ${JSON.stringify(answer)}`);
    }
    const others = Object.fromEntries(WRITES.map(id => [id, {}]));
    assert.deepEqual(inputsFor("write_refusal", { ...others, [step]: { message: "The page changed." } }),
      { update_message: "", public_message: "", publish_message: "", [PORTS[step] + "_message"]: "The page changed." });
  }
  assert.deepEqual(inputsFor("write_refuse_run", { start: { cinatra_run_id: "run" }, write_refusal: { output: "The page changed." } }),
    { sentence: "The page changed.", cinatra_run_id: "run" });
  const path = walk({ verdict: "write", writeStep: "update" }, "refused");
  assert.equal(path.at(-1), "write_refused");
  assert.equal(path.includes("emit_output"), false);
});

test("the check refuses a change of the body that the review cannot show, when it goes public", () => {
  const hidden = "This change contains something that cannot be shown for review, so it was not saved.";
  const apart = "A change that goes public can be made in only one place of the text at a time, not on both sides of a picture, a link, the edge of a list or another element that stays. Nothing was saved. Ask for each change in a request of its own.";
  const answer = (before, after, patch = {}) => {
    const read = { ...base, body: before, proposedFields: [{ field: "body", value: after }], ...patch };
    return extract(renderWrap(withBinding(read)));
  };
  const picture = "<p><img src='/a.png' alt='Door'></p>";
  const link = "<p>Read <a href='/a'>the plan</a> today.</p>";
  const both = (value) => "<p>A</p>" + value;
  for (const [label, before, after, refusal] of [
    ["another picture", "<p>A</p>" + picture, "<p>B</p>" + picture.replace("a.png", "b.png")],
    ["a removed picture", "<p>A</p>" + picture, "<p>B</p>"],
    ["a picture moved inside its paragraph", "<p>A B <img src='/a'> C</p>", "<p>A <img src='/a'> B C</p>"],
    ["words beside a picture in one paragraph", "<p>A <img src='/a'></p>", "<p>B <img src='/a'></p>"],
    ["words in nested formatting", "<p><span><span>A</span>B</span></p>", "<p><span><span>A</span>C</span></p>"],
    ["words in a paragraph with a link", both(link), both(link.replace("today", "now"))],
    ["another link address", both(link), "<p>B</p>" + link.replace("'/a'", "'/b'")],
    ["a paragraph with a link that becomes a heading", both(link), "<p>B</p><h2>Read <a href='/a'>the plan</a> today.</h2>"],
    ["new bold words", "<p>A new plan</p>", "<p>A <b>new</b> price</p>"],
    ["a new list", "<p>A</p>", "<p>A</p><ul><li>B</li></ul>"],
    ["a class", "<p>A</p>", "<p class='wide'>B</p>"],
    ["a script", "<p>A</p>", "<p>B</p><script>x()</script>"],
    ["a tag that is not closed", "<p>A</p>", "<p>B</p><img src='/a.png'"],
    ["an empty paragraph", "<p>A</p>", "<p>B</p><p></p>"],
    ["an empty paragraph with a space entity", "<p>A</p>", "<p>B</p><p>&nbsp;</p>"],
    ["an empty paragraph with a sign that has no width", "<p>A</p>", "<p>B</p><p>\u200b</p>"],
    ["an empty paragraph that becomes an empty heading", "<p>A</p><p></p>", "<p>B</p><h2></h2>"],
    ["an empty paragraph from a single closing tag", "<p>A</p>", "<p>B</p></p>"],
    ["an empty list item", "<ul><li>A</li></ul>", "<ul><li>B</li><li></li></ul>"],
    ["a heading that is not closed", "<h2>A</h2><p>B</p>", "<h2>A<p>C</p>"],
    ["words without a paragraph", "<p>A</p>", "<p>A</p>B"],
    ["a picture taken out of a comment", "<p>A</p><!-- <img src='/a.png'> -->", "<p>B</p><img src='/a.png'>"],
    ["words inside a comment", "<!-- <p>x</p> --><p>A</p>", "<!-- <p>y</p> --><p>A</p>"],
    ["words inside a script", "<p>A</p><script>x('<p>y</p>')</script>", "<p>A</p><script>x('<p>z</p>')</script>"],
    ["words inside a text area", "<p>A</p><TEXTAREA><p>y</p></TEXTAREA>", "<p>A</p><TEXTAREA><p>z</p></TEXTAREA>"],
    ["words after a tag with a stray quote", "<a href='x''>k</a><img data-caption=\"> <p>A</p>\">", "<a href='x''>k</a><img data-caption=\"> <p>B 'C'</p>\">"],
    ["words inside a character data section", "<svg><![CDATA[ a > b <p>A</p> <img src=x> ]]></svg>", "<svg><![CDATA[ a > b <p>B ]]></p> <img src=x> ]]></svg>"],
    ["words after a wrong end tag", "<textarea></textareax> <p>A</p></textarea>", "<textarea></textareax> <p>B</p></textarea>"],
    ["words beside a script inside a comment", "<script><!-- <script> </script> --> <p>A</p></script>", "<script><!-- <script> </script> --> <p>B</p></script>"],
    ["words after a comment with a sign that ends a tag", "<!-- a > <p>x</p> --><p>A</p>", "<!-- a > <p>y</p> --><p>A</p>"],
    ["words beside a comment that ends early", "<p>A</p><!--> <p>x</p> -->", "<p>B</p><!--> <p>y</p> -->"],
    ["words beside an element that is not in the list", "<p>A</p><custom-box></custom-box>", "<p>B</p><custom-box></custom-box>"],
    ["words beside a frame with content", "<p>A</p><iframe src='/a'>x</iframe>", "<p>B</p><iframe src='/a'>x</iframe>"],
    ["words beside a tag without a space between attributes", "<p>A</p><img src='/a'alt='b'>", "<p>B</p><img src='/a'alt='b'>"],
    ["a closing tag that does not match", "<p>A</p>", "<h2>B</p>"],
    ["words inside an attribute", "<p>A</p><img alt=\"<p>x</p>\">", "<p>A</p><img alt=\"<p>y</p>\">"],
    ["words after an element that is closed in another order", "<div><b></div></b><p>A</p>", "<div><b></div></b><p>B</p>"],
    ["words after a paragraph that is not closed", "<p>x<p>A</p>", "<p>x<p>B</p>"],
    ["words inside a link in a list", "<ul><li><a href='/a'><p>A</p></a></li></ul>", "<ul><li><a href='/a'><p>B</p></a></li></ul>"],
    ...["a href='/a'", "A HREF='/a'", "b", "span", "blockquote", "details", "s", "del", "pre", "figure", "caption", "audio", "video", "picture"].map(tag =>
      [`words inside ${tag}`, `<${tag}><p>Old</p></${tag.split(" ")[0]}>`, `<${tag}><p>New</p></${tag.split(" ")[0]}>`]),
  ].map(row => [...row, hidden]).concat([
    ["words that cross a picture", "<p>One two</p><img src='/a'>", "<p>One</p><img src='/a'><p>two</p>"],
    ["words that cross a picture backwards", "<p>One</p><img src='/a'><p>two three</p>", "<p>One two</p><img src='/a'><p>three</p>"],
    ["words that cross a link", "<p>One two</p>" + link + "<p>three</p>", "<p>One</p>" + link + "<p>two three</p>"],
    ["words that cross the edge of a list", "<ul><li>One two</li></ul><p>three</p>", "<ul><li>One</li></ul><p>two three</p>"],
    ["a picture moved past a paragraph", "<p>A</p>" + picture + "<p>B</p>", "<p>A</p><p>B</p>" + picture],
    ["a picture moved beside another change", "<p>A</p>" + picture + "<p>B</p><p>C</p>", "<p>A</p><p>B</p>" + picture + "<p>D</p>"],
    ["a picture moved past a paragraph of the same words", "<p>A</p>" + picture + "<p>A</p>", "<p>A</p><p>A</p>" + picture],
    ["one of two like pictures moved", "<p>A</p>" + picture + picture, picture + "<p>A</p>" + picture],
    ["a paragraph that leaves its list item", "<ul><li><p>A</p><p>B</p></li></ul>", "<ul><li><p>A</p></li><p>B</p></ul>"],
    ["words in two places, one of them inside a link", "<p>A</p><a href='/a'><p>B</p></a>", "<p>C</p><a href='/a'><p>D</p></a>"],
    ["other words on both sides of a picture", "<p>A</p>" + picture + "<p>B</p>", "<p>C</p>" + picture + "<p>D</p>"],
    ["a new item in a list and a paragraph after it", "<ul>\n<li>A</li>\n</ul>", "<ul>\n<li>A</li>\n<li>B</li>\n</ul>\n<p>C</p>"],
  ].map(row => [...row, apart]))) {
    for (const patch of [{}, { nodeStatus: "draft", publish: true }]) {
      const result = answer(before, after, patch);
      assert.equal(result.verdict, "refused", label);
      assert.equal(result.refusal, refusal, label);
      assert.deepEqual(result.pages, [], label);
    }
    assert.equal(answer(before, after, { nodeStatus: "draft" }).writeStep, "update", `${label} can be saved in a draft`);
  }
  for (const [label, before, after] of [
    ["words of a field without markup", "A", "B > A & C"],
    ["a paragraph beside a picture", "<p>A</p>" + picture, "<p>B</p>\n" + picture + "\n"],
    ["a paragraph beside a link", both(link), "<p>B</p>" + link],
    ["words after a closed link and a line break", "<a href='/a'>x</a><br><hr/>" + link + "<p>A</p>", "<a href='/a'>x</a><br><hr/>" + link + "<p>B</p>"],
    ["two paragraphs that become one", picture + "<p>One</p><p>two</p>" + picture, picture + "<p>One two</p>" + picture],
    ...["div", "section class='wide'", "article", "main", "ul", "ol", "li", "TABLE", "thead", "tbody", "tfoot", "tr", "th", "td"].map(tag =>
      [`words inside ${tag}`, `<${tag}><p>Old</p></${tag.split(" ")[0]}>`, `<${tag}><p>New</p></${tag.split(" ")[0]}>`]),
    ["a paragraph beside a frame", "<p>A</p><iframe src='/a'></iframe>", "<p>B</p><iframe src='/a'></iframe>"],
    ["a paragraph beside other markup in the usual form", "<P>x</P><p>A</p><div class=\"a b\" data-x><br /><img src=/a width=5 alt='a > b'><hr/></div>", "<P>x</P><p>B</p><div class=\"a b\" data-x><br /><img src=/a width=5 alt='a > b'><hr/></div>"],
    ["a paragraph beside a comment", "<!-- note --><p>A</p>", "<!-- note --><p>B</p>"],
    ["a new paragraph after an empty one", "<p>A</p>\n<p>&nbsp;</p>\n", "<p>A</p>\n<p>&nbsp;</p>\n<p>New</p>"],
    ["a paragraph removed before a picture", "<p>First</p>" + picture + "<p>A</p>", picture + "<p>A</p>"],
    ["a new item in a list", "<ul>\n<li>A</li>\n</ul>", "<ul>\n<li>A</li>\n<li>B</li>\n</ul>"],
    ["a paragraph that becomes a heading", "<p>A</p><p>B</p>", "<h2>A</h2><p>B</p>"],
    ["a paragraph in a table", "<table><tr><td><p>A</p></td></tr></table>", "<table><tr><td><p>B</p></td></tr></table>"],
    ["text outside the basic plane", "<p>\u{1F600} A</p>" + picture, "<p>\u{1F600} \u{1F600} B</p>" + picture],
  ]) {
    assert.equal(answer(before, after).writeStep, "public", label);
    assert.equal(answer(before, after, { nodeStatus: "draft", publish: true }).writeStep, "public", label);
  }
});

test("the title and every other field are reviewed exactly as they are stored, without anything taken out", () => {
  const shown = (result) => JSON.parse(result.pages[0].content).excerpts.map(e => [e.region, e.published, e.proposed]);
  const plain = "Contact <support>  or call\n&amp; ask", html = "<p>One <a href='/a'>two</a></p>";
  for (const [field, value] of [["title", plain], ["title", html], ["field_note", plain], ["field_note", html], ["field_note", "<support>"]]) {
    const change = { ...base, proposedFields: [{ field, value }] };
    for (const patch of [{}, { nodeStatus: "draft" }]) {
      assert.deepEqual(shown(extract(renderWrap(withBinding({ ...change, ...patch })))), [[field, "Old", value]]);
      assert.deepEqual(shown(extract(renderWrap(withBinding({ ...base, ...patch, title: "T", fieldValues: [{ field: "field_note", value }],
        proposedFields: [{ field: "field_note", value: "New" }] })))), [["field_note", value, "New"]]);
    }
    const release = extract(renderWrap(withBinding({ ...change, nodeStatus: "draft", publish: true })));
    assert.ok(shown(release).some(e => e[0] === field && e[1] === "" && e[2] === value));
  }
  const good = withBinding({ ...base, nodeStatus: "draft", publish: true, proposedFields: [] });
  const stored = extract(renderWrap({ ...good, pageFields: { title: "<support>", body: "Contact <support>", field_a: "Contact <support>", field_b: "<support>", field_c: " \u200b" } }));
  assert.deepEqual(shown(stored), [["title", "", "<support>"], ["body", "", "Contact <support>"], ["field_a", "", "Contact <support>"], ["field_b", "", "<support>"]]);
  // Tags that do not close in order are no markup of a page: the text is shown as it is stored.
  for (const text of ["Use the <code> element", "<p>Use the <b> tag</p>", "One </p> two", "<p>One<p>two"]) {
    const [row] = shown(extract(renderWrap({ ...good, pageFields: { title: "", body: text } })));
    assert.deepEqual(row, ["body", "", text]);
  }
  assert.deepEqual(shown(extract(renderWrap({ ...good, pageFields: { title: "", body: "<p>One<br>two <b>three</b></p>" } }))), [["body", "", "One two three"]]);
  // The only text of a page is a tag that is no HTML element.
  const lone = extract(renderWrap({ ...good, pageFields: { title: "", body: "<support>" } }));
  assert.deepEqual(shown(lone), [["body", "", "<support>"]]);
});

test("the review names the page by the title that was read with the binding", () => {
  for (const patch of [{}, { nodeStatus: "draft" }, { nodeStatus: "draft", publish: true }, { nodeStatus: "draft", publish: true, proposedFields: [] }]) {
    const good = withBinding({ ...base, proposedFields: [{ field: "body", value: "New" }], ...patch });
    const answer = extract(renderWrap({ ...good, title: "Earlier", pageFields: { ...good.pageFields, title: "Now" } }));
    assert.equal(answer.pageTitle, "Now");
    assert.equal(answer.pages[0].title, "Now");
    const { page, excerpts } = JSON.parse(answer.pages[0].content);
    assert.equal(page.title, "Now");
    assert.ok(excerpts.every(e => e.region !== "title" || e.proposed === "Now"));
    // A site that returns no title leaves the name of the first read.
    if (patch.publish) continue;
    const { title: _, ...rest } = good.pageFields;
    const unnamed = extract(renderWrap({ ...good, pageFields: rest }));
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
        assert.deepEqual(values, { nodeId: "3", changes, reason: "" });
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
