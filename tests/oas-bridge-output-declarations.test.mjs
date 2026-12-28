// Pin the change fields from the proposal check through the flow outputs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));

const CHANGE_MEMBERS = ["field", "before", "after"];

/** An object level counts as declared when it names at least one member. */
function assertDeclaredMembers(where, schema, expectedKeys) {
  assert.ok(
    schema && typeof schema === "object",
    `${where}: no schema object to carry member declarations`,
  );
  const properties = schema.properties;
  assert.ok(
    properties && typeof properties === "object" && Object.keys(properties).length > 0,
    `${where}: declares no members — the runtime sends this level CLOSED and EMPTY`,
  );
  for (const key of expectedKeys) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(properties, key),
      `${where}: member '${key}' is read by a consumer but not declared`,
    );
    assert.equal(
      properties[key].type,
      "string",
      `${where}: member '${key}' should be declared as a string`,
    );
  }
}

/** Find a `changes` entry in a named list of the named component. */
function componentProperty(componentId, listKey, title) {
  const component = oas["$referenced_components"]?.[componentId];
  assert.ok(component, `component '${componentId}' is missing from the flow`);
  const entry = (component[listKey] ?? []).find((o) => o && o.title === title);
  assert.ok(entry, `component '${componentId}' declares no ${listKey} '${title}'`);
  return entry;
}

test("proposal_check / changes declares its item members", () => {
  const output = componentProperty("proposal_check", "outputs", "changes");
  assert.equal(output.type, "array");
  assertDeclaredMembers(
    "proposal_check / changes items",
    output.json_schema?.items,
    CHANGE_MEMBERS,
  );
});

test("the flow's own `changes` output carries the same declaration", () => {
  const output = (oas.outputs ?? []).find((o) => o && o.title === "changes");
  assert.ok(output, "the flow declares no output 'changes'");
  assert.equal(output.type, "array");
  assertDeclaredMembers(
    "flow outputs / changes items",
    output.json_schema?.items,
    CHANGE_MEMBERS,
  );
});

test("emit_output's `changes` input carries the same declaration", () => {
  const input = componentProperty("emit_output", "inputs", "changes");
  assert.equal(input.type, "array");
  assertDeclaredMembers(
    "emit_output inputs / changes items",
    input.json_schema?.items,
    CHANGE_MEMBERS,
  );
});

test("the end node's `changes` output carries the same declaration", () => {
  const output = componentProperty("end", "outputs", "changes");
  assert.equal(output.type, "array");
  assertDeclaredMembers(
    "end outputs / changes items",
    output.json_schema?.items,
    CHANGE_MEMBERS,
  );
});
