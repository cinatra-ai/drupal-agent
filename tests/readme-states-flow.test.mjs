import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const oas = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const flow = oas.$referenced_components.change_public_page.data.tool;
test("the README says that a change to a public page is public", () => {
  assert.equal(flow, "drupal_node_publish");
  assert.match(readme, /For a published page, the agent changes the public page with `drupal_node_publish`/);
});
test("the README does not describe a published edit as a draft", () => {
  assert.doesNotMatch(readme, /drupal_node_create_draft_revision|draft revision/);
});
