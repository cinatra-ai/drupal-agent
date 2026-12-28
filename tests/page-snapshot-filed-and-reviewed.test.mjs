import { extract, renderWrap, inputsFor } from "./flow-helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const parts = oas.$referenced_components ?? {};

const EXTENSION = "@cinatra-ai/website-artifacts";
const PAGE_TYPE = "@cinatra-ai/website-artifacts:page-snapshot";
const PACKAGE_NAME = "@cinatra-ai/drupal-agent";
const LLM_BRIDGE_PATH = "/api/llm-bridge";
const PASSTHROUGH_PATH = "/api/agents/passthrough";

/** Steps in declaration order. */
const ROAD = [
  "start",
  "read_node",
  "compose_change",
  "public_change_road",
  "public_change_branch",
  "read_binding",
  "proposal_check_wrap",
  "proposal_check",
  "proposal_branch",
  "proposal_refuse_run",
  "proposal_refused",
  "file_page",
  "page_review_gate",
  "write_branch",
  "update_page",
  "update_result",
  "update_result_branch",
  "publish_branch",
  "change_public_page",
  "public_result",
  "public_result_branch",
  "write_refusal",
  "write_refuse_run",
  "write_refused",
  "publish_page",
  "publish_result",
  "publish_result_branch",
  "emit_output",
  "end",
];

const WRITE_TOOLS = ["drupal_node_update", "drupal_node_publish"];

function part(id) {
  const node = parts[id];
  assert.ok(node, `the flow declares the step "${id}"`);
  return node;
}

const titles = (list) => (list ?? []).map((entry) => entry.title);

function declared(list, title) {
  const entry = (list ?? []).find((e) => e && e.title === title);
  assert.ok(entry, `"${title}" is declared`);
  return entry;
}

function edgeInto(node, input) {
  return (oas.data_flow_connections ?? []).find(
    (e) => e.destination_node.$component_ref === node && e.destination_input === input,
  );
}

function edgesInto(node, input) {
  return (oas.data_flow_connections ?? []).filter(
    (e) => e.destination_node.$component_ref === node && e.destination_input === input,
  );
}

function assertEdge(node, input, fromNode, fromOutput) {
  const edge = edgeInto(node, input);
  assert.ok(edge, `"${node}.${input}" is edge-sourced`);
  assert.equal(edge.source_node.$component_ref, fromNode, `"${node}.${input}" comes from "${fromNode}"`);
  assert.equal(edge.source_output, fromOutput, `"${node}.${input}" comes from "${fromNode}.${fromOutput}"`);
}

function memberKeys(schema) {
  assert.ok(schema && typeof schema === "object", "a schema object declares the members");
  const properties = schema.properties;
  assert.ok(properties && typeof properties === "object", "the level declares its members");
  return Object.keys(properties).sort();
}

function assertStringItems(output) {
  assert.equal(output.type, "array");
  const items = output.json_schema?.items;
  assert.deepEqual(memberKeys(items), ["field", "value"]);
  assert.equal(items.properties.field.type, "string");
  assert.equal(items.properties.value.type, "string");
}

// ---------------------------------------------------------------------------
// A COPY of the display's form reader, as plain JavaScript, from
// @cinatra-ai/cms-snapshot-artifact src/cms-page-model.ts at commit
// 1fc58a05c93c4d1c431110b00f18dbdf9a9d4216 (framableAddress and parseCmsPage
// with the helpers they call).
// ---------------------------------------------------------------------------
const CMS_PAGE_FORM_MARKER = "cinatraCmsPage";
const CMS_PAGE_FORM_VERSION = 1;
const CMS_PAGE_MAX_EXCERPTS = 200;
const SYSTEMS = ["wordpress", "drupal"];
const KINDS = ["heading", "paragraph", "list-item"];

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function framableAddress(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  return value;
}

function parseExcerpt(value) {
  if (!isRecord(value)) return null;
  const { region, position, kind, level, published, proposed } = value;
  if (typeof region !== "string" || region.length === 0) return null;
  if (typeof position !== "number" || !Number.isInteger(position) || position < 0) return null;
  if (typeof kind !== "string" || !KINDS.includes(kind)) return null;
  if (typeof published !== "string" || typeof proposed !== "string") return null;
  let headingLevel = null;
  if (kind === "heading") {
    if (level === undefined) headingLevel = 2;
    else if (typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 6) headingLevel = level;
    else return null;
  }
  return { region, position, kind, level: headingLevel, published, proposed };
}

function parseCmsPage(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-json" };
  }
  if (!isRecord(value) || !(CMS_PAGE_FORM_MARKER in value)) return { ok: false, reason: "not-the-form" };
  if (value[CMS_PAGE_FORM_MARKER] !== CMS_PAGE_FORM_VERSION) return { ok: false, reason: "form-version" };

  const excerpts = value.excerpts;
  if (excerpts === undefined || (Array.isArray(excerpts) && excerpts.length === 0)) {
    return { ok: false, reason: "no-excerpts" };
  }

  const system = value.system;
  const page = value.page;
  if (typeof system !== "string" || !SYSTEMS.includes(system)) return { ok: false, reason: "malformed" };
  if (!isRecord(page) || typeof page.title !== "string") return { ok: false, reason: "malformed" };
  if (!Array.isArray(excerpts) || excerpts.length > CMS_PAGE_MAX_EXCERPTS) return { ok: false, reason: "malformed" };

  const parsed = [];
  for (const entry of excerpts) {
    const excerpt = parseExcerpt(entry);
    if (excerpt === null) return { ok: false, reason: "malformed" };
    parsed.push(excerpt);
  }

  return {
    ok: true,
    page: {
      system,
      page: {
        title: page.title,
        address: framableAddress(page.address),
        cmsAddress: framableAddress(page.cmsAddress),
      },
      readAt: typeof value.readAt === "string" ? value.readAt : null,
      excerpts: parsed,
    },
  };
}

// The display's Drupal fixture form, copied from the same commit's
// tests/cms-page-fixture.ts (lines 9-63; the Drupal form at 59-63).
const DRUPAL_FIXTURE_FORM = {
  cinatraCmsPage: 1,
  system: "drupal",
  page: {
    title: "Pricing - 2026 plans",
    address: "https://example.org/pricing",
    cmsAddress: "https://example.org/node/7/edit",
  },
  readAt: "2026-09-29T10:00:00.000Z",
  excerpts: [
    {
      region: "title",
      position: 0,
      kind: "heading",
      level: 1,
      published: "Pricing that grows with you",
      proposed: "Pricing - 2026 plans",
    },
    {
      region: "content",
      position: 2,
      kind: "paragraph",
      published: "Three plans, a price held since 2024, and the migration note under each.",
      proposed: "Three plans, one price change, and the migration note under each.",
    },
    {
      region: "content",
      position: 5,
      kind: "list-item",
      published: "Team - 35 per seat",
      proposed: "Team - 39 per seat",
    },
  ],
};

// ---------------------------------------------------------------------------

test("S1 only reviewed writes can run", () => {
  assert.deepEqual(
    (oas.nodes ?? []).map((n) => n.$component_ref),
    ROAD,
    "the flow's steps, in road order",
  );
  for (const id of ROAD) part(id);
  const edges = (oas.control_flow_connections ?? []).map((e) => [
    e.from_node.$component_ref,
    e.to_node.$component_ref,
  ]);
  const sequence = (first, last) => {
    const steps = ROAD.slice(ROAD.indexOf(first), ROAD.indexOf(last) + 1);
    return steps.slice(1).map((to, i) => [steps[i], to]);
  };
  const expected = [
    ...sequence("start", "read_binding"),
    ["public_change_branch", "proposal_check_wrap"],
    ...sequence("read_binding", "proposal_branch"),
    ["proposal_branch", "file_page"],
    ["proposal_branch", "emit_output"],
    ["proposal_branch", "proposal_refuse_run"],
    ["proposal_refuse_run", "proposal_refused"],
    ["proposal_refused", "end"],
    ...sequence("file_page", "write_branch"),
    ...["update_page", "change_public_page", "publish_page", "proposal_refuse_run"].map(id => ["write_branch", id]),
    ["update_page", "update_result"],
    ["update_result", "update_result_branch"],
    ["update_result_branch", "publish_branch"],
    ["update_result_branch", "write_refusal"],
    ["publish_branch", "publish_page"],
    ["publish_branch", "emit_output"],
    ["publish_branch", "emit_output"],
    ["change_public_page", "public_result"],
    ["public_result", "public_result_branch"],
    ["public_result_branch", "emit_output"],
    ["public_result_branch", "write_refusal"],
    ["write_refusal", "write_refuse_run"],
    ["write_refuse_run", "write_refused"],
    ["write_refused", "end"],
    ["publish_page", "publish_result"],
    ["publish_result", "publish_result_branch"],
    ["publish_result_branch", "emit_output"],
    ["publish_result_branch", "write_refusal"],
    ["emit_output", "end"],
  ];
  assert.deepEqual(edges, expected, "control edges in order");
  assert.equal(oas.start_node.$component_ref, "start");
});

test("S2 the read step reads the node and composes its public address", () => {
  const node = part("read_node");
  const compose = part("compose_change");
  assert.equal(node.component_type, "ApiNode");
  assert.ok(node.url.includes(LLM_BRIDGE_PATH), "the read step is a bridge step");
  assert.equal(node.url, compose.url);
  assert.equal(node.http_method, compose.http_method);
  assert.equal(node.data.agent_id, compose.data.agent_id);
  assert.deepEqual(node.data.cinatra_llm, compose.data.cinatra_llm);
  assert.equal(node.data.agent_run_id, "{{ agent_run_id }}");
  assert.equal("toolbox_ids" in node.data, false, "the read step keeps the default toolbox offer");
  assert.equal(node.metadata.cinatra.riskClass, "read_only");
  assert.equal(node.metadata.cinatra.requiresApproval, false);
  assert.equal(node.metadata.cinatra.packageName, PACKAGE_NAME);

  const system = node.data.system;
  assert.ok(system.includes("drupal_node_get"), "the read step names drupal_node_get");
  assert.ok(system.includes("drupal_instances_list"), "the read step names drupal_instances_list");
  for (const tool of WRITE_TOOLS) {
    assert.equal(system.includes(tool), false, `the read step never names ${tool}`);
  }

  assert.deepEqual(titles(node.inputs), ["instanceId", "nodeId", "agent_run_id"]);
  assertEdge("read_node", "instanceId", "start", "instanceId");
  assertEdge("read_node", "nodeId", "start", "nodeId");
  assertEdge("read_node", "agent_run_id", "start", "cinatra_run_id");

  assert.deepEqual(titles(node.outputs), ["title", "body", "missingFields", "fieldValues", "address", "error", "nodeStatus", "nodeBundle", "nodeLanguage"]);
  assert.equal(declared(node.outputs, "nodeLanguage").type, "string");
  assert.equal(declared(node.outputs, "title").type, "string");
  assert.equal(declared(node.outputs, "body").type, "string");
  assert.equal(declared(node.outputs, "address").type, "string");
  assertStringItems(declared(node.outputs, "fieldValues"));
  const error = declared(node.outputs, "error");
  assert.equal(error.type, "object");
  assert.deepEqual(memberKeys(error.json_schema), ["code", "message"]);
});

test("S3 the composer proposes fields and explicit publication only", () => {
  const node = part("compose_change");
  assert.equal(node.component_type, "ApiNode");
  assert.ok(node.url.includes(LLM_BRIDGE_PATH), "the compose step is a bridge step");
  assert.deepEqual(node.data.toolbox_ids, [], "no tool joins the compose step");
  assert.equal(node.metadata.cinatra.riskClass, "read_only");

  assertEdge("compose_change", "instructions", "start", "instructions");
  for (const output of ["title", "body", "fieldValues", "address", "error"]) {
    assertEdge("compose_change", output, "read_node", output);
  }

  assert.deepEqual(titles(node.outputs), ["proposedFields", "publish"]);
  assertStringItems(declared(node.outputs, "proposedFields"));
  assert.deepEqual(declared(node.outputs, "publish"), { title: "publish", type: "boolean", default: false });
  assert.doesNotMatch(node.data.system, /pageTitle|pageForm|cinatraCmsPage/);
  assert.match(node.data.system, /only when the user's instructions explicitly ask to publish/);
  assert.match(node.data.system, /reviewer finding or a correction is never a request to publish/);
  assert.match(node.data.system, /Apply only what the findings ask for/);
});

function form(proposedFields, read = {}, publish = false) {
  const sources = {
    start: { nodeId: "007", instanceId: "site" },
    read_binding: {},
    read_node: { title: "Title", body: "Old", fieldValues: [], missingFields: [], nodeStatus: "draft",
      error: { code: "" }, address: "https://example.org/node/7", ...read },
    compose_change: { proposedFields, publish },
  };
  const proposal_check = extract(renderWrap(inputsFor("proposal_check_wrap", sources)));
  const { pages } = inputsFor("file_page", { ...sources, proposal_check });
  assert.equal(pages.length, 1);
  const raw = JSON.parse(pages[0].content);
  assert.deepEqual(Object.keys(raw).sort(), ["cinatraCall", "cinatraCmsPage", "excerpts", "page", "system"]);
  assert.deepEqual(Object.keys(raw.page).sort(), ["address", "cmsAddress", "title"]);
  const newTitle = proposedFields.find(({ field }) => field === "title")?.value;
  assert.equal(pages[0].title, newTitle ?? raw.page.title);
  const parsed = parseCmsPage(pages[0].content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.page.system, "drupal");
  return { raw, parsed, proposal_check };
}

test("the filed title is a single heading", () => {
  const { raw, parsed } = form([{ field: "title", value: "New" }]);
  assert.equal(raw.excerpts.length, 1);
  assert.equal(raw.excerpts[0].published, "Title");
  assert.equal(raw.excerpts[0].proposed, "New");
  assert.equal("readAt" in raw, false, "the filed form carries no readAt key");
  assert.equal(raw.page.cmsAddress, `${raw.page.address}/edit`, "the edit address is the address plus /edit");
  assert.deepEqual(
    parsed.page.excerpts[0],
    { region: "title", position: 0, kind: "heading", level: 1, published: raw.excerpts[0].published, proposed: raw.excerpts[0].proposed },
    "the title is one heading block of level 1 at position 0",
  );

  const fixture = parseCmsPage(JSON.stringify(DRUPAL_FIXTURE_FORM));
  assert.equal(fixture.ok, true, "the display's Drupal fixture form parses");
  assert.equal(fixture.page.system, "drupal");
  assert.deepEqual(parseCmsPage(JSON.stringify({ ...raw, excerpts: [] })), { ok: false, reason: "no-excerpts" });
});

test("S4 the filing step files the page form as the display's type, and the pack declares it produces that type", () => {
  const node = part("file_page");
  assert.equal(node.component_type, "ApiNode");
  assert.ok(node.url.includes(PASSTHROUGH_PATH), "the filing step is a passthrough step");
  assert.equal(node.data.tool, "artifact_materialize");
  const input = node.data.input;
  assert.equal(input.extension, EXTENSION);
  assert.equal(input.objectTypeId, PAGE_TYPE);
  assert.equal(input.declaredMime, "application/json");
  assert.equal(input.node_id, "file_page");
  assert.equal(node.metadata.cinatra.rewriteStep, "compose_change", "the step whose model wrote the change");
  assert.equal(input.node_id, node.id, "the filing step names its own id");
  assert.equal(input.memberTitleField, "title");
  assert.equal(input.memberContentField, "content");
  assert.equal(input.title, undefined);
  assert.equal(input.content, "{# pyagentspec-input-hint (do not remove): {{ pages }} #}{{ pages | tojson }}");
  assert.equal(node.data.agent_run_id, "{{ cinatra_run_id }}");
  assertEdge("file_page", "pages", "proposal_check", "pages");
  assert.equal(edgesInto("file_page", "pages").length, 1);
  assert.deepEqual(titles(node.inputs), ["pages", "cinatra_run_id"]);
  assert.deepEqual(titles(node.outputs), ["artifacts", "reviewTargets"]);
  assertEdge("file_page", "cinatra_run_id", "start", "cinatra_run_id");
  assert.equal(node.metadata.cinatra.riskClass, "write");
  assert.equal(node.metadata.cinatra.requiresApproval, false);
  assert.equal(node.metadata.cinatra.packageName, PACKAGE_NAME);

  assert.deepEqual(pkg.cinatra.produces, [{ extension: EXTENSION, objectTypeId: PAGE_TYPE }]);
  const deps = pkg.cinatra.dependencies;
  assert.equal(deps[0].packageName, "@cinatra-ai/drupal-mcp-connector", "the connector entry stays first");
  assert.deepEqual(deps[1], {
    packageName: EXTENSION,
    edgeType: "runtime",
    versionConstraint: { kind: "semver-range", range: "^0.1.0" },
    requirement: "required",
    kind: "artifact",
  });
  for (const list of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const names = Object.keys(pkg[list] ?? {});
    assert.deepEqual(
      names.filter((n) => n.startsWith("@cinatra-ai/")),
      [],
      `no first-party name in the npm ${list}`,
    );
  }
});

test("S5 the filing step names the filed revision to the review step, the flow's one pause", () => {
  const gate = part("page_review_gate");
  assert.equal(gate.component_type, "InputMessageNode");
  assert.equal(gate.metadata.cinatra.artifactReview?.targetsInput, "reviewTargets");
  assert.equal(gate.metadata.cinatra.a2uiSurfaceId, "drupal-agent:page-review");
  assert.ok(titles(gate.inputs).includes("reviewTargets"), "the review step declares the input its marker names");
  assertEdge("page_review_gate", "reviewTargets", "file_page", "reviewTargets");
  assertEdge("page_review_gate", "pageTitle", "read_node", "title");
  assert.equal(edgesInto("page_review_gate", "pageTitle").length, 1, "the title the review shows has one source, the read step");

  assert.equal(edgesInto("page_review_gate", "reviewTargets").length, 1);
  assert.equal(gate.metadata.cinatra.requiresApproval, true);
  const pauses = (oas.nodes ?? [])
    .map((n) => n.$component_ref)
    .filter((id) => parts[id]?.component_type === "InputMessageNode");
  assert.deepEqual(pauses, ["page_review_gate"], "exactly one InputMessageNode in the flow");
});

test("S7 no module of the pack hands the review set over: the pack declares no tool module", () => {
  assert.equal(pkg.cinatra.tools, undefined);
  const calls = (oas.nodes ?? [])
    .map((n) => parts[n.$component_ref])
    .filter((node) => node?.data?.tool === "extension_tool")
    .map((node) => node.data.input?.name);
  assert.deepEqual(calls, [], "the review set is not handed over by an extension_tool call");
});

test("S8 the end node preserves the content outputs with an empty reason and binds nothing: the snapshot is filed during the run", () => {
  const end = part("end");
  assert.deepEqual(titles(end.outputs), ["nodeId", "changes", "reason"]);
  assert.deepEqual(titles(oas.outputs), ["nodeId", "changes", "reason"]);
  assert.deepEqual(
    (end.outputs ?? []).filter((o) => o.cinatra?.artifact).map((o) => o.title),
    [],
    "no end output carries a binding",
  );
  assert.deepEqual(
    (oas.outputs ?? []).filter((o) => o.cinatra?.artifact).map((o) => o.title),
    [],
    "no flow output carries a binding",
  );
  assertEdge("end", "nodeId", "proposal_check", "nodeId");
  assertEdge("end", "changes", "proposal_check", "changes");
  const filings = (oas.nodes ?? [])
    .map((n) => n.$component_ref)
    .filter((id) => parts[id]?.data?.tool === "artifact_materialize");
  assert.deepEqual(filings, ["file_page"], "the one filing happens during the run, before the end");
});

test("S6 the filed words come from the exact fields sent to Drupal", () => {
  const proposed = [
    { field: "field_a", value: "  More\t details " },
    { field: "body", value: "<p>  Hello\n world </p><p>Next\tline</p>" },
    { field: "field_z", value: "<h2> New  heading </h2><ul><li> First </li><li>Second</li></ul>" },
    { field: "title", value: "  Odd\n\t spacing  " },
  ];
  const fieldValues = [{ field: "field_z", value: "Z" }, { field: "field_a", value: "A" }];
  const { raw, proposal_check } = form(proposed, { fieldValues });
  const { fieldsJson } = inputsFor("update_page", { proposal_check, start: {} });
  const sent = JSON.parse(fieldsJson);
  assert.deepEqual(sent, Object.fromEntries(proposed.map(({ field, value }) => [field, value])));
  assert.equal(proposal_check.expectedBindingJson, "", "an unpublished page is written without a binding");
  assert.deepEqual(raw.excerpts.map(e => [e.region, e.position, e.kind]), [
    ["title", 0, "heading"], ["body", 0, "paragraph"], ["body", 1, "paragraph"],
    ["field_z", 0, "heading"], ["field_z", 1, "list-item"], ["field_z", 2, "list-item"],
    ["field_a", 0, "paragraph"],
  ]);
  for (const [field, value] of Object.entries(sent)) {
    const words = raw.excerpts.filter(e => e.region === field).map(e => e.proposed).join(" ");
    assert.equal(words, value.replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " "));
  }
});

test("a bold-only change keeps one pair of equal words", () => {
  const { raw } = form([{ field: "body", value: "<p>Keep</p><p><b>Same</b></p>" }],
    { body: "<p>Keep</p><p>Same</p>", title: "  ", address: "" });
  assert.deepEqual(raw.page, { title: "7", address: null, cmsAddress: null });
  assert.deepEqual(raw.excerpts, [
    { region: "body", position: 1, kind: "paragraph", level: null, published: "Same", proposed: "Same" },
  ]);
});

test("two regions share the limit of 200 excerpts and keep the last words", () => {
  const body = Array.from({ length: 205 }, (_, i) => "<p>Word" + i + "</p>").join("");
  const { raw } = form([{ field: "body", value: body }, { field: "title", value: "New" }]);
  assert.equal(raw.excerpts.length, 200);
  assert.equal(raw.excerpts[0].region, "title");
  assert.deepEqual(raw.excerpts.slice(1).map(e => e.position), Array.from({ length: 199 }, (_, i) => i));
  assert.equal(raw.excerpts.at(-1).proposed, "Word198 Word199 Word200 Word201 Word202 Word203 Word204");
});

test("the limit of 200 excerpts never puts words under another field", () => {
  const long = Array.from({ length: 205 }, (_, i) => "<p>Word" + i + "</p>").join("");
  for (const count of [199, 200, 205]) {
    const { raw } = form([
      { field: "body", value: long.split("</p>").slice(0, count).join("</p>") + "</p>" },
      { field: "field_note", value: "<p>First note</p><p>Second note</p>" },
      { field: "field_other", value: "Other words" },
    ], { fieldValues: [{ field: "field_note", value: "Note" }, { field: "field_other", value: "Other" }] });
    assert.equal(raw.excerpts.length, 200);
    const words = (region) => raw.excerpts.filter((e) => e.region === region).map((e) => e.proposed).join(" ");
    assert.equal(words("body"), Array.from({ length: count }, (_, i) => "Word" + i).join(" "));
    assert.equal(words("field_note"), "First note Second note");
    assert.equal(words("field_other"), "Other words");
    assert.deepEqual([...new Set(raw.excerpts.map((e) => e.region))], ["body", "field_note", "field_other"]);
  }
});

test("a draft that goes public without a text change is filed with its whole text", () => {
  const { raw, parsed, proposal_check } = form([], {
    title: "Opening hours",
    body: "<h2>Hours</h2><p>Monday to <b>Friday</b></p><p><img src='/a.png' alt='Door'></p><ul><li>Saturday: closed</li></ul>",
    fieldValues: [{ field: "field_note", value: "Ring twice" }, { field: "field_empty", value: "" }],
  }, true);
  assert.equal(proposal_check.writeStep, "publish");
  assert.deepEqual(proposal_check.changes, [], "the run still reports no text change");
  assert.deepEqual(raw.excerpts, [
    { region: "title", position: 0, kind: "heading", level: 1, published: "", proposed: "Opening hours" },
    { region: "body", position: 0, kind: "heading", level: 2, published: "", proposed: "Hours" },
    { region: "body", position: 1, kind: "paragraph", level: null, published: "", proposed: "Monday to Friday" },
    { region: "body", position: 3, kind: "list-item", level: null, published: "", proposed: "Saturday: closed" },
    { region: "field_note", position: 0, kind: "paragraph", level: null, published: "", proposed: "Ring twice" },
  ], "every text of the draft, and no passage without words");
  assert.equal(parsed.page.excerpts.length, 5);
});

test("a changed draft that also goes public is filed as the whole draft it becomes", () => {
  const read = { title: "Opening hours", body: "<p>Keep</p><p>Old</p>", fieldValues: [{ field: "field_note", value: "Ring twice" }] };
  const words = (raw) => raw.excerpts.map((e) => [e.region, e.position, e.published, e.proposed]);
  const body = form([{ field: "body", value: "<p>Keep</p><p>New</p>" }], read, true);
  assert.equal(body.proposal_check.writeStep, "update");
  assert.equal(body.proposal_check.publishAfter, "yes");
  assert.deepEqual(words(body.raw), [
    ["title", 0, "", "Opening hours"], ["body", 0, "", "Keep"], ["body", 1, "", "New"], ["field_note", 0, "", "Ring twice"],
  ]);
  // A correction of the title shows the body too, because the body goes public with it.
  const title = form([{ field: "title", value: "New hours" }], read, true);
  assert.deepEqual(words(title.raw), [
    ["title", 0, "", "New hours"], ["body", 0, "", "Keep"], ["body", 1, "", "Old"], ["field_note", 0, "", "Ring twice"],
  ]);
  assert.deepEqual(title.proposal_check.changes, [{ field: "title", before: "Opening hours", after: "New hours" }],
    "the run still reports the change alone");
  // A draft that stays a draft is filed with its changes.
  assert.deepEqual(words(form([{ field: "title", value: "New hours" }], read, false).raw), [["title", 0, "Opening hours", "New hours"]]);
});

/** The check's answer for a draft that the person asked to publish. */
const publishing = (read, proposedFields = []) => extract(renderWrap(inputsFor("proposal_check_wrap", {
  start: { nodeId: "7", instanceId: "site" },
  read_binding: {},
  read_node: { title: "Title", body: "", fieldValues: [], missingFields: [], nodeStatus: "draft", error: { code: "" }, address: "", ...read },
  compose_change: { proposedFields, publish: true },
})));
const assertNotPublished = (answer, refusal = "The page could not be read, so no edit can be saved.") => {
  assert.equal(answer.verdict, "refused");
  assert.equal(answer.refusal, refusal);
  assert.equal(answer.publishAfter, "no");
  assert.deepEqual(answer.pages, []);
};

test("a draft whose body was not read does not go public, also with another field changed", () => {
  assertNotPublished(publishing({ missingFields: ["body"] }));
  assertNotPublished(publishing({ missingFields: ["body"] }, [{ field: "title", value: "New title" }]));
});

test("a draft without any word does not go public, because there is nothing to show", () => {
  for (const body of ["", "<p><img src='/a.png' alt='Door'></p>", "<p>&nbsp;</p><!-- note -->"]) {
    assertNotPublished(publishing({ title: "", body, fieldValues: [{ field: "field_note", value: " " }] }));
  }
  assert.equal(publishing({ title: "", body: "<p>Word</p>" }).writeStep, "publish");
  // The draft as it becomes counts: another picture brings no word, a first word does.
  const picture = { title: "", body: "<p><img src='/a.png' alt='Door'></p>" };
  assertNotPublished(publishing(picture, [{ field: "body", value: "<p><img src='/b.png' alt='Gate'></p>" }]));
  assert.equal(publishing(picture, [{ field: "body", value: picture.body + "<p>Word</p>" }]).publishAfter, "yes");
});

test("nothing goes public with a changed picture or a new empty passage, because the review cannot show it", () => {
  const read = { title: "Hours", body: "<p>Keep</p><p><img src='/a.png' alt='Door'></p><p>Old <img src='/c.png'></p>",
    fieldValues: [{ field: "field_note", value: "Note" }] };
  const body = (value) => [{ field: "body", value }];
  const notShown = "This change affects a picture or an empty paragraph that cannot be shown for review, so it was not saved.";
  const publicPage = (proposedFields) => extract(renderWrap(inputsFor("proposal_check_wrap", {
    start: { nodeId: "7", instanceId: "site" },
    read_node: { ...read, missingFields: [], nodeStatus: "published", nodeLanguage: "en", error: { code: "" }, address: "" },
    read_binding: { binding: { instanceId: "site", nid: 7, language: "en", published: true }, fields: { title: read.title, body: read.body, field_note: "Note" } },
    compose_change: { proposedFields, publish: false },
  })));
  for (const change of [
    body("<p>Keep</p><p><img src='/b.png' alt='Gate'></p><p>Old <img src='/c.png'></p>"),
    body("<p>Keep</p><p><img src='/a.png' alt='Door'></p><p>Old <img src='/d.png'></p>"),
    body("<p>Keep</p><p>New</p><IMG src='/a>b.png'><p>Old</p>"),
    body("<p>Keep</p><p>New <drupal-media data-entity-uuid='1'></drupal-media></p>"),
    body("<p>Keep</p><p>New <custom-box></custom-box></p>"),
    body("<p>Keep</p><p></p>"),
    body(read.body + "<ul><li></li></ul>"),
    body(read.body + "<ul><li><p></p></li></ul>"),
    body("<p>Keep</p><p>New</p>"),
    body("<p>Keep</p><p><img src='/a.png' alt='Door'></p><p>Old <img src='/c.png'></p><p>New <img src='/c.png'></p>"),
    [{ field: "field_note", value: "Note <img src='/b.png'>" }],
  ]) {
    assertNotPublished(publishing(read, change), notShown);
    assertNotPublished(publicPage(change), notShown);
    assert.equal(form(change, read, false).proposal_check.writeStep, "update", "the change itself can still be saved in the draft");
  }
  // A field that loses its last word would leave the review, also when only a picture of the draft stays in it.
  for (const change of [
    body("<p><img src='/a.png' alt='Door'></p>"),
    [{ field: "field_note", value: "<b></b>" }],
  ]) {
    assertNotPublished(publishing(read, change), "A field cannot be emptied by this agent, so nothing was saved.");
    assert.equal(form(change, read, false).proposal_check.writeStep, "update", "the change itself can still be saved in the draft");
  }
  // The same pictures do not stop a change of words.
  for (const change of [
    body("<p>Keep</p><p><img src='/a.png' alt='Door'></p><p>New <img src='/c.png'></p>"),
    [{ field: "title", value: "New hours" }],
  ]) {
    assert.equal(publishing(read, change).publishAfter, "yes");
    assert.equal(publicPage(change).writeStep, "public");
  }
});

test("an ordinary change of words beside an empty paragraph or a picture goes public", () => {
  const picture = "<p><img src='/a.png' alt='Door'></p>";
  const empty = "<p>&nbsp;</p>";
  for (const kept of [empty, picture]) {
    for (const [before, after] of [
      ["<p>A</p>\n" + kept + "\n", "<p>A</p>\n" + kept + "\n<p>New</p>"],
      ["<p>First</p>\n" + kept + "\n<p>A</p>\n", kept + "\n<p>A</p>\n"],
      ["<p>A</p>\n" + kept + "\n<p>Last</p>\n", "<p>A</p>\n" + kept + "\n"],
      ["<ul><li>A</li></ul>" + kept, "<p>A</p>" + kept],
      [kept + "<ul><li><p>A</p></li></ul>", kept + "<ul><li><p>A</p></li>\n<li class='b'>\n<p>B</p></li></ul>"],
      ["<p>A</p>" + kept, "<p>A</p>" + kept + "<ul><li><p>B</p></li></ul>"],
    ]) {
      const read = { title: "Hours", body: before, fieldValues: [] };
      const change = [{ field: "body", value: after }];
      assert.equal(publishing(read, change).publishAfter, "yes", after);
      assert.equal(extract(renderWrap(inputsFor("proposal_check_wrap", {
        start: { nodeId: "7", instanceId: "site" },
        read_node: { ...read, missingFields: [], nodeStatus: "published", nodeLanguage: "en", error: { code: "" }, address: "" },
        read_binding: { binding: { instanceId: "site", nid: 7, language: "en", published: true }, fields: { title: read.title, body: before } },
        compose_change: { proposedFields: change, publish: false },
      }))).writeStep, "public", after);
    }
  }
});

test("a draft with more fields than excerpts does not go public", () => {
  const fieldValues = Array.from({ length: 199 }, (_, i) => ({ field: "field_" + i, value: "Word" }));
  assertNotPublished(publishing({ body: "Body", fieldValues }), "The change is too long to be released, so nothing was saved.");
  assertNotPublished(publishing({ body: "Body", fieldValues }, [{ field: "title", value: "New title" }]),
    "The change is too long to be released, so nothing was saved.");
  assert.equal(publishing({ body: "Body", fieldValues: fieldValues.slice(1) }).pages.length, 1);
});

