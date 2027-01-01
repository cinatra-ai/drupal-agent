// cinatra-ai/cinatra#7458 — a page is published as the person saw it, or not at all.
//
// These cases walk the flow as the application's flow runtime does: a step that
// ends writes its outputs along the data edges into the inputs of the later
// steps, so of two steps that write one input the later one decides. The model
// steps and the site are stand-ins; the check runs through jq, as in the runtime.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const oas = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const parts = oas.$referenced_components;
const id = (ref) => ref.$component_ref;

const BINDING = {
  instanceId: "site-1", target: "https://example.org", nid: 7, language: "en", published: false,
  expected_default_revision_id: 12, expected_latest_revision_id: 12, expected_changed: 1700000000,
  workflow_fingerprint: "a".repeat(64), preimage_fingerprint: "b".repeat(64),
};
const item = (value, format) => [format ? { value, summary: "", format } : { value }];
const page = (body, more = {}) => ({ title: item("Opening hours"), body: item(body, "basic_html"), ...more });
const REVIEWED = [{ artifactId: "a-1", representationRevisionId: "r-1" }];
const FALLBACK = "It could not be verified that the page was published. Look at the page before you try again.";

/** The text of a call or a message as it leaves the step: a slot gives the value, or its JSON. */
const filled = (text, given) => text.replace(/\{#[\s\S]*?#\}/g, "").replace(/\{\{ (\w+)( \| tojson)? \}\}/g, (_m, name, json) => (json ? JSON.stringify(given[name]) : String(given[name])));
const sent = (value, given) => typeof value === "string" ? filled(value, given)
  : Array.isArray(value) ? value.map((entry) => sent(entry, given))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, sent(entry, given)])) : value;

/** The small templates of this road, read from the flow itself. */
function render(step, inputs) {
  let template = step.template.replace(/\{#[\s\S]*?#\}/g, "");
  const holds = (test) => test.split(" and ").every((part) => {
    const [, name, sign, wanted] = part.match(/^(\w+) (==|!=|is) (.+)$/);
    return (JSON.stringify(inputs[name]) === JSON.stringify(JSON.parse(wanted))) === (sign !== "!=");
  });
  const choices = [...template.matchAll(/\{% (?:(?:el)?if (.+?)|else) %\}([\s\S]*?)(?=\{% (?:elif|else|endif))/g)];
  if (choices.length > 0) template = choices.find(([, test]) => test === undefined || holds(test))[2];
  const first = template.match(/^\{\{ \((\w+) or ""\) \| trim or \((\w+) or ""\) \| trim or "([^"]+)" \}\}$/);
  if (first) return (inputs[first[1]] ?? "").trim() || (inputs[first[2]] ?? "").trim() || first[3];
  return template.replace(/\{\{ (\w+) \| tojson \| replace\('`', '\\\\u0060'\) \}\}/g, (_m, name) => JSON.stringify(inputs[name]).replace(/`/g, "\\u0060"));
}

function extract(step, text) {
  return Object.fromEntries(step.outputs.map((output) => {
    let answer = null;
    try {
      answer = JSON.parse(execFileSync("jq", ["-c", step.output_values[output.title]], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }));
    } catch (error) {
      if (error.code === "ENOENT") assert.fail("These tests require jq on PATH.");
    }
    return [output.title, answer === null ? output.default : answer];
  }));
}

/** The runtime refuses to load a call step with an input that its call does not use. */
test("each input of a call step stands in its call", () => {
  for (const step of Object.values(parts).filter((part) => part.component_type === "ApiNode")) {
    const used = new Set(JSON.stringify([step.url, step.data]).replace(/\{#.*?#\}/g, "").match(/\{\{\s*\w+/g).map((slot) => slot.replace(/\W/g, "")));
    for (const { title } of step.inputs) assert.ok(used.has(title), `${step.id} uses ${title}`);
  }
});

/** Walks the flow from its start to its end and answers the steps it took and the end's outputs. */
function run({ stored, instructions = "Publish this page.", binding = BINDING, task = "publish", proposedFields = [], read = {}, published = { ok: true, message: "" }, saved = {} }) {
  const answers = {
    start: { instanceId: "site-1", nodeId: "7", nodeBundle: "", nodeStatus: "", instructions, cinatra_run_id: "run-1" },
    read_node: { title: "As the model read it", body: "", fieldValues: [], address: "https://www.example.org/node/7", error: { code: "", message: "" }, nodeStatus: "draft", nodeBundle: "page", nodeLanguage: "en", bodyRead: "yes", ...read },
    compose_change: { pageTitle: "As the model read it", proposedFields, task, pageForm: { cinatraCmsPage: 1, system: "drupal", page: { title: "From the compose step" }, excerpts: [] } },
    read_binding: { binding, stored_fields: stored },
    file_page: { artifactId: "a-1", representationRevisionId: "r-1" },
    gather_page_review: { reviewTargets: JSON.stringify(REVIEWED), reviewedPage: REVIEWED },
    page_review_gate: { pageReviewNote: "" },
    publish_page: published,
    load_node: { nodeId: "7", changes: [], reason: "", outcome: "no_change", ...saved },
    outcome_refuse_run: { ok: true },
  };
  const values = {};
  const steps = [];
  const inputs = {};
  const calls = {};
  let message;
  let at = id(oas.start_node);
  for (;;) {
    const step = parts[at];
    steps.push(at);
    const given = {};
    const declared = step.component_type === "EndNode" ? step.outputs : step.inputs ?? [];
    for (const input of at === "start" ? [] : declared) {
      const value = values[`${at}.${input.title}`];
      given[input.title] = value === undefined ? input.default : value;
      assert.notEqual(given[input.title], undefined, `${at} has a value for ${input.title}`);
    }
    inputs[at] = given;
    if (step.component_type === "OutputMessageNode") message = filled(step.message, given);
    if (step.component_type === "ApiNode") calls[at] = sent(step.data, given);
    if (step.component_type === "EndNode") {
      assert.deepEqual(JSON.parse(message), given, "the message the caller reads says the same as the outputs");
      return { steps, inputs, calls, end: given };
    }
    let outputs = answers[at] ?? {};
    let taken;
    if (step.component_type === "PluginTemplateNode") outputs = { output: at === "outcome_check_wrap" ? "" : render(step, given) };
    else if (at === "outcome_check") outputs = { verdict: "ok", reason: "" };
    else if (step.component_type === "PluginExtractNode") outputs = extract(step, given.text);
    else if (step.component_type === "BranchingNode") taken = step.mapping[given.verdict] ?? "default";
    for (const edge of oas.data_flow_connections) {
      if (id(edge.source_node) !== at) continue;
      const declaredDefault = step.outputs?.find((o) => o.title === edge.source_output)?.default;
      values[`${id(edge.destination_node)}.${edge.destination_input}`] = outputs[edge.source_output] ?? declaredDefault;
    }
    const next = oas.control_flow_connections.filter((e) => id(e.from_node) === at && (taken === undefined || e.from_branch === taken));
    assert.equal(next.length, 1, `${at} has one way on`);
    at = id(next[0].to_node);
  }
}

const words = (result) => JSON.parse(result.calls.file_page.input.content).excerpts.map((e) => [e.region, e.position, e.kind, e.level, e.published, e.proposed]);
/** A refusal before the publication reaches no review and no step that writes to the site. */
function assertRefused(result, reason, { atTheSite = false } = {}) {
  assert.deepEqual(result.steps.filter((step) => ["file_page", "publish_page", "load_node"].includes(step)), atTheSite ? ["file_page", "publish_page"] : [], reason);
  assert.deepEqual(result.end, { nodeId: "7", changes: [], reason });
  assert.deepEqual(result.calls.outcome_refuse_run, { tool: "run_refuse", input: { sentence: reason }, agent_run_id: "run-1" }, "the run is refused with the same sentence");
  assert.ok(!result.steps.includes("emit_output"), "no answer of a success");
}

test("an edit hands the write step the page that was filed and reviewed, beside the fields to write", () => {
  const proposedFields = [{ field: "title", value: "Opening hours and holidays" }];
  const result = run({ stored: {}, instructions: "Change the title.", task: "edit", proposedFields });
  assert.ok(result.steps.indexOf("load_node") > result.steps.indexOf("page_review_gate"));
  assert.deepEqual(result.inputs.load_node.reviewedPage, [
    { artifactId: result.inputs.load_node.artifactId, representationRevisionId: result.inputs.load_node.representationRevisionId },
  ]);
  assert.ok(result.calls.load_node.user.includes(`- reviewedPage: ${JSON.stringify(REVIEWED)}\n`));
  assert.deepEqual(result.inputs.load_node.proposedFields, proposedFields);
  // The card names the item with the title it was filed under, which is the
  // title the read step answered.
  assert.equal(result.calls.file_page.input.title, "As the model read it");
  assert.equal(result.inputs.load_node.title, "As the model read it");
});

test("a draft is published after the review, with the state it was shown in", () => {
  const result = run({ stored: page("<h2>Weekdays</h2>\n<p>We open at nine.</p>", { field_note: item("Ring the bell"), field_picture: [{ target_id: 5 }] }) });
  assert.deepEqual(result.steps.slice(result.steps.indexOf("publication_branch")), [
    "publication_branch", "file_page", "gather_page_review", "page_review_gate", "reviewed_branch", "publish_page",
    "publish_result", "publish_result_branch", "emit_output", "end",
  ]);
  assert.deepEqual(words(result), [
    ["title", 0, "heading", 1, "", "Opening hours"],
    ["body", 0, "heading", 2, "", "Weekdays"],
    ["body", 1, "paragraph", null, "", "We open at nine."],
    ["field_note", 0, "paragraph", null, "", "Ring the bell"],
  ]);
  assert.deepEqual(result.inputs.file_page.pageForm.page, { title: "Opening hours", address: "https://www.example.org/node/7", cmsAddress: "https://www.example.org/node/7/edit" });
  // The calls as they leave the flow: the read, the filed snapshot, and the publication with the state that was read.
  assert.deepEqual(result.calls.read_binding, { tool: "drupal_node_read_for_edit", input: { instanceId: "site-1", nid: "7" }, agent_run_id: "run-1" });
  const { expectedBindingJson, ...target } = result.calls.publish_page.input;
  assert.equal(result.calls.publish_page.tool, "drupal_node_publish");
  assert.equal(result.calls.publish_page.agent_run_id, "run-1");
  assert.deepEqual(target, { instanceId: "site-1", nodeId: "7" });
  assert.deepEqual(JSON.parse(expectedBindingJson), BINDING, "the site compares the page with the state that was read");
  assert.deepEqual(result.calls.gather_page_review.input.reviewedPage, REVIEWED, "the reviewed snapshot is the filed one");
  // The application takes an argument only from what the card showed: a text row, or `cinatraCall` of a shown item.
  assert.deepEqual(JSON.parse(result.calls.file_page.input.content).cinatraCall, { expectedBindingJson });
  assert.deepEqual(result.inputs.publish_page.reviewedPage, REVIEWED, "the card shows the reviewed page, given as a list");
  for (const [step, input] of [["file_page", "pageTitle"], ["page_review_gate", "pageTitle"]]) {
    assert.equal(result.inputs[step][input], "Opening hours", `${step} names the stored title`);
  }
  assert.deepEqual(result.end, { nodeId: "7", changes: [], reason: "" });
});

test("bold and italic words, lists, quotes and words outside a paragraph are shown and published", () => {
  const result = run({ stored: page("<p>We open <strong>early</strong> and <em>close late</em>.</p><ol><li>Monday</li></ol><ul><li><b>Tuesday</b></li></ul><blockquote><p>Welcome</p></blockquote>Come in") });
  assert.deepEqual(words(result).slice(1).map(([, , kind, , , proposed]) => [kind, proposed]), [
    ["paragraph", "We open early and close late."], ["list-item", "Monday"], ["list-item", "Tuesday"], ["paragraph", "Welcome"], ["paragraph", "Come in"],
  ]);
  assert.ok(result.steps.includes("publish_page"));
});

test("the supported forms may stand inside each other, and every word is shown", () => {
  const shown = (body) => words(run({ stored: page(body) })).slice(1).map(([, , kind, level, , proposed]) => [kind, level, proposed]);
  assert.deepEqual(shown("<p><strong><em>Important</em></strong></p>"), [["paragraph", null, "Important"]]);
  assert.deepEqual(shown("<h2>Open <em>all <b>day</b></em></h2><ul><li>Monday<ul><li><strong>Morning</strong></li></ul></li><li><p>Sunday</p></li></ul><blockquote><p>One</p>two</blockquote>"), [
    ["heading", 2, "Open all day"], ["list-item", null, "Monday"], ["list-item", null, "Morning"], ["paragraph", null, "Sunday"], ["paragraph", null, "One"], ["paragraph", null, "two"],
  ]);
  const tags = ["p", "h2", "ul", "ol", "li", "blockquote", "strong", "b", "em", "i"];
  for (const outer of tags) {
    const body = tags.map((inner) => `<${outer}>one <${inner}>two</${inner}> three</${outer}>`).join("");
    assert.equal(shown(body).map(([, , text]) => text).join(""), "one two three".repeat(tags.length), outer);
  }
  assert.deepEqual(words(run({ stored: page("", { body: item("<h1>Hours</h1>", "full_html") }) }))[1], ["body", 0, "heading", 1, "", "Hours"]);
  assert.deepEqual(shown("<b><i>".repeat(200) + "deep" + "</i></b>".repeat(200)), [["paragraph", null, "deep"]]);
});

test("a page with something the review cannot show is not published, and the sentence names it", () => {
  const cases = [
    ['<p>See <a href="https://example.org">this</a></p>', "a link"],
    ["<p>Hours</p><!-- old hours -->", "a comment"],
    ["<p>Hours &#8212; new</p>", "a character that is written as a code"],
    ["<p>Hours & prices</p>", "an ampersand"],
    ["<p>Ho\u200burs</p>", "an invisible character"],
    ['<p>Hours</p><img src="/a.png">', "a picture"],
    ["<p>One<br>two</p>", "a line break"],
    ["<p></p>", "an empty paragraph, heading, list or quote"],
    ["<p><em> </em></p>", "an empty paragraph, heading, list or quote"],
    ["<ul></ul><p>Hours</p>", "an empty paragraph, heading, list or quote"],
    ["<p>Ho<b>urs</p></b>", "tags that do not close in order"],
    ["<p>Hours", "tags that do not close in order"],
    ["<p>Hours</em></p>", "tags that do not close in order"],
    ['<p><strong><a href="/x">Hours</a></strong></p>', "a link"],
    ["<p><strong><u>Hours</u></strong></p>", "words with a format"],
    ['<p class="big">Hours</p>', "a paragraph of an unusual form"],
    ["<p>Hours</p><custom-map></custom-map>", "an element"],
  ];
  for (const [body, what] of cases) {
    for (const stored of [page(body), page("<p>Hours</p>", { field_note: item(body, "basic_html") })]) {
      assertRefused(run({ stored }), `This page holds ${what} in its text, which the review cannot show. The agent did not publish it.`);
    }
  }
  for (const more of [{ body: item("<p>Hours</p>", "plain_text") }, { field_note: item("<p>Hours</p>", "plain_text") }, { body: item("<h1>Hours</h1>", "basic_html") }, { field_note: [{ value: "<p>Hours</p>", format: null }] }]) {
    assertRefused(run({ stored: page("<p>Hours</p>", more) }),
      "This page holds tags in a text format that shows them in another way in its text, which the review cannot show. The agent did not publish it.");
  }
  assertRefused(run({ stored: page("<p>Hours</p>", { field_note: item("Ring\u200b") }) }),
    "This page holds an invisible character in its text, which the review cannot show. The agent did not publish it.");
  assertRefused(run({ stored: page("<p>Hours</p>", { body: [{ value: "<p>Hours</p>", summary: "Short", format: "basic_html" }] }) }),
    "This page has a field that the review cannot show exactly as it is stored, so nothing was published.");
  assertRefused(run({ stored: page("<p>Hours</p>", { field_link: [{ uri: "https://example.org", title: "Buy now" }] }) }),
    "This page has a link in a field of its own, which the review cannot show. The agent did not publish it.");
  assertRefused(run({ stored: page("<p>Hours</p>", { field_note: [{ value: "One" }, { value: "Two" }] }) }),
    "This page has a field that the review cannot show exactly as it is stored, so nothing was published.");
});

test("each formatted field is shown block by block, and a field without a format as it is stored", () => {
  const result = run({ stored: page("<p>Hours</p>", { field_note: item("<h3>Door</h3><ul><li>Ring <b>twice</b></li></ul><p>Wait</p>", "full_html"), field_code: item("<b> & &amp;") }) });
  assert.deepEqual(words(result).slice(2), [
    ["field_note", 0, "heading", 3, "", "Door"],
    ["field_note", 1, "list-item", null, "", "Ring twice"],
    ["field_note", 2, "paragraph", null, "", "Wait"],
    ["field_code", 0, "paragraph", null, "", "<b> & &amp;"],
  ]);
  assert.ok(result.steps.includes("publish_page"));
});

test("200 parts are shown, and a page with more is not published", () => {
  const note = (count) => ({ field_note: item("<p>a</p>".repeat(count), "basic_html") });
  assert.equal(words(run({ stored: page("<p>a</p>".repeat(199)) })).length, 200);
  assert.equal(words(run({ stored: page("<p>a</p>".repeat(99), note(100)) })).length, 200);
  for (const stored of [page("<p>a</p>".repeat(200)), page("<p>a</p>".repeat(100), note(100))]) {
    assertRefused(run({ stored }), "This page has more than 200 parts, and the review cannot show more. Nothing was published.");
  }
});

test("a page that is public already, or was not read, is not published", () => {
  assertRefused(run({ stored: page("<p>a</p>"), binding: { ...BINDING, published: true } }),
    "This page is public already. The agent publishes only a page that is not public yet, so nothing was published.");
  const unread = "The page could not be read, so nothing was published.";
  for (const binding of [{}, { ...BINDING, nid: 8 }, { ...BINDING, instanceId: "site-2" }, { ...BINDING, published: undefined }]) {
    assertRefused(run({ stored: page("<p>a</p>"), binding }), unread);
  }
  for (const stored of [{}, { body: item("<p>a</p>", "basic_html") }, page("<p>a</p>", { field_note: "text" }), page("<p>a</p>", { title: item(" ") })]) {
    assertRefused(run({ stored }), unread);
  }
});

test("only a plain answer opens a road that writes; every other answer asks what is meant", () => {
  const proposedFields = [{ field: "title", value: "New" }];
  // null is an answer that was left out. Two of the cases come with a change that could be saved.
  for (const answer of [{ task: "unclear", proposedFields }, { task: null, proposedFields }, { task: null }, { task: "unclear" }, { task: "" }, { task: "Publish" }, { task: "edit and publish", proposedFields }, { task: "publish", proposedFields }]) {
    const result = run({ stored: page("<p>a</p>"), instructions: "Change the title to New and publish this page.", ...answer });
    assertRefused(result, "It is not clear whether this page should be changed or published, and the agent does only one of the two for each request. Which of the two do you want? Nothing was saved or published.");
    assert.ok(!result.steps.includes("read_binding"), "nothing more is read");
  }
});

test("a publication that the site refuses ends with no changes and the site's own reason", () => {
  const changed = 'The page "Hours" changed\nsince it was read.';
  assertRefused(run({ stored: page("<p>a</p>"), published: { ok: false, message: changed } }), changed, { atTheSite: true });
  for (const published of [{ ok: false, message: "" }, { ok: false, message: "  " }, {}]) {
    assertRefused(run({ stored: page("<p>a</p>"), published }), FALLBACK, { atTheSite: true });
  }
});

test("a publication goes on when the read step did not get the body: it reads the stored page itself", () => {
  const stored = { title: [{ value: "Opening hours" }] };
  const result = run({ stored, read: { bodyRead: "no" } });
  assert.ok(result.steps.includes("read_binding"));
  assert.ok(result.steps.includes("publish_page"));
  assert.ok(!result.steps.includes("answers_check"));
  assert.equal(result.end.reason, "");
});

test("a request to edit takes the road it took, and reaches no publication", () => {
  // Whether the words ask for an edit is the model's answer; here it is given.
  const instructions = "Change the title to New.";
  const result = run({ instructions, task: "edit", stored: {}, proposedFields: [{ field: "title", value: "New" }], saved: { changes: [{ field: "title", before: "Old", after: "New" }], outcome: "saved" } });
  assert.deepEqual(result.steps, [
    "start", "read_node", "compose_change", "request_kind", "request_branch", "answers_wrap", "answers_check", "answers_branch",
    "file_page", "gather_page_review", "page_review_gate", "reviewed_branch", "load_node", "outcome_check_wrap", "outcome_check", "outcome_branch", "emit_output", "end",
  ]);
  assert.deepEqual(JSON.parse(result.calls.file_page.input.content), { cinatraCmsPage: 1, system: "drupal", page: { title: "From the compose step" }, excerpts: [] });
  assert.equal(result.inputs.compose_change.instructions, instructions, "the compose step gets the person's words");
  assert.deepEqual(result.end.changes, [{ field: "title", before: "Old", after: "New" }]);
});

test("the edit step cannot publish, and the compose step asks for a publication only on the person's request", () => {
  assert.doesNotMatch(JSON.stringify(parts.load_node), /drupal_node_publish/);
  assert.match(parts.load_node.data.system, /This step never publishes a page/);
  assert.deepEqual(parts.compose_change.outputs.find((o) => o.title === "task"), {"title": "task", "type": "string", "description": "edit, publish or unclear. edit: the instructions ask for no publication. publish: they only ask to publish this page now. unclear: everything else. Only edit and publish lead to a step that writes.", "json_schema": {"enum": ["edit", "publish", "unclear"]}}, "the three words, and no default: a missing answer is no answer");
  assert.match(parts.compose_change.data.system, /`publish` only when they explicitly ask to publish this page now and ask for nothing else about it\./);
  assert.match(parts.compose_change.data.system, /such as a date of publication to change, is no request to publish\./);
  assert.match(parts.compose_change.data.system, /reviewer findings and corrections are always `edit`/);
  assert.match(parts.compose_change.data.system, /In every other case `unclear`: they ask for a change and for a publication, for a publication at a later time, or you are not sure what they ask for\./);
});
