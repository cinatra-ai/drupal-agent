import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { oas, parts } from "./flow-helpers.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const edgesInto = (node) =>
  oas.data_flow_connections
    .filter((e) => e.destination_node.$component_ref === node)
    .map((e) => `${e.source_node.$component_ref}.${e.source_output}->${e.destination_input}`)
    .sort();

test("jq is on the PATH", () => {
  try {
    assert.ok(execFileSync("jq", ["--version"], { encoding: "utf8" }).startsWith("jq-"));
  } catch (error) {
    if (error.code === "ENOENT") assert.fail("These tests require jq on PATH.");
    throw error;
  }
});

test("the end step has a default for each output a refused proposal does not supply", () => {
  // The refusal ends the run before the write step. Without a default the runtime does not load the flow.
  assert.deepEqual(parts.end.outputs.map(({ title, default: value }) => [title, value]), [["nodeId", ""], ["changes", []], ["reason", ""]]);
});

test("a review remark starts a run that checks the revised proposal before review and write", () => {
  const { lifecycle } = pkg.cinatra;
  assert.deepEqual(lifecycle.repairFindingsInput, { input: "instructions" });
  assert.equal(Object.hasOwn(pkg.cinatra, "regenerate"), false);
  assert.equal(Object.hasOwn(lifecycle, "regenerate"), false);
  assert.ok(oas.inputs.some((input) => input.title === "instructions"));
  assert.deepEqual(edgesInto("compose_change").filter((edge) => edge.endsWith("->instructions")), ["start.instructions->instructions"]);

  // The read of the binding and both checks must precede filing and every write.
  function reachableWithout(blocked) {
    const seen = new Set([oas.start_node.$component_ref]);
    for (const id of seen) {
      for (const edge of oas.control_flow_connections) {
        const to = edge.to_node.$component_ref;
        if (edge.from_node.$component_ref === id && to !== blocked) seen.add(to);
      }
    }
    return seen;
  }
  for (const target of ["file_page", "update_page", "change_public_page", "publish_page"]) {
    assert.ok(reachableWithout().has(target));
    for (const step of ["read_binding", "proposal_check", "proposal_branch"]) {
      assert.equal(reachableWithout(step).has(target), false, `${target} requires ${step}`);
    }
  }
});

test("the README says a refused edit, or a reviewed change that saved nothing, ends the run as failed", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /A refused edit ends the run as failed with the reason/);
  assert.match(readme, /a reviewed change that saved nothing ends the run as failed, never as an empty diff/);
  assert.doesNotMatch(readme, /Empty `changes` and empty `reason` mean no field diff/);
  assert.doesNotMatch(readme, /Refusal writes no content/, "a write that could not be verified may have been saved");
  assert.match(readme, /A write that could not be verified may have been saved/);
});

test("the refusal fallback uses the same output shape and the pack ships no code", () => {
  assert.equal(parts.proposal_refused.message,
    parts.emit_output.message.replace("{{ changes }} ", "").replace("{{ changes | tojson }}", "[]"));
  assert.equal(pkg.cinatra.tools, undefined);
  assert.equal(existsSync(new URL("../cinatra/tools", import.meta.url)), false);
  assert.doesNotMatch(JSON.stringify(oas), /extension_tool/);
});

test("the check uses the start IDs and the actual read", () => {
  const sources = {
    start: ["nodeId", "instanceId", "cinatra_run_id"],
    read_node: ["title", "body", "missingFields", "fieldValues", "nodeBundle", "nodeStatus", "nodeLanguage", "error", "address"],
    compose_change: ["proposedFields", "publish"],
    read_binding: ["binding"],
  };
  assert.deepEqual(edgesInto("proposal_check_wrap"), Object.entries(sources)
    .flatMap(([node, keys]) => keys.map(k => `${node}.${k}->${k}`)).concat("read_binding.fields->pageFields", "read_binding.stored_fields->storedFields").sort());
  assert.deepEqual(edgesInto("proposal_check"), ["proposal_check_wrap.output->text"]);
  assert.deepEqual(edgesInto("proposal_branch"), ["proposal_check.verdict->verdict"]);
  assert.deepEqual(edgesInto("write_branch"), ["proposal_check.writeStep->verdict"]);
  assert.deepEqual(edgesInto("write_result_branch"), ["write_result.output->verdict"]);
  assert.deepEqual(edgesInto("proposal_refuse_run"),
    ["proposal_check.refusal->sentence", "start.cinatra_run_id->cinatra_run_id"]);
  assert.equal(parts.proposal_refuse_run.data.tool, "run_refuse");
  assert.match(parts.read_node.data.system, /unknown/);
  assert.match(parts.read_node.data.system, /nodeLanguage.*langcode/);
  assert.match(parts.compose_change.data.system, /Apply only changes explicitly requested/);
  for (const id of ["emit_output", "end"]) {
    assert.deepEqual(edgesInto(id), ["proposal_check.changes->changes", "proposal_check.nodeId->nodeId", "proposal_check.refusal->reason"]);
    const ports = id === "end" ? parts.end.outputs : parts.emit_output.inputs;
    assert.deepEqual(ports.find(port => port.title === "reason"), { title: "reason", type: "string", default: "" });
  }
  assert.equal(oas.outputs.find(port => port.title === "reason").type, "string");
});
