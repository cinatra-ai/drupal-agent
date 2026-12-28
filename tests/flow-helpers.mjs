import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const oas = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
export const parts = oas.$referenced_components;

export function inputsFor(node, sources) {
  return Object.fromEntries(oas.data_flow_connections
    .filter(e => e.destination_node.$component_ref === node)
    .map(({ source_node, source_output, destination_input: key }) => {
      const value = sources[source_node.$component_ref][source_output];
      const input = parts[node].inputs?.find(i => i.title === key);
      return [key, value === undefined ? input?.default : value];
    }));
}

export function nextNode(id, verdict) {
  const { mapping } = parts[id];
  const taken = Object.hasOwn(mapping, verdict) ? mapping[verdict] : "default";
  return oas.control_flow_connections.find((e) => e.from_node.$component_ref === id && e.from_branch === taken).to_node.$component_ref;
}

// ------------------------------------------------------------------ rendering

/** Python's json.dumps for a string with ensure_ascii. */
function pyString(s) {
  let out = '"';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const c = s.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (c < 0x20 || c > 0x7f) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

/** Jinja's `tojson` for the JSON values these cases use (integers as Python ints). */
function tojson(value) {
  const dump = (v) => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return Number.isInteger(v) ? BigInt(v).toString() : String(v);
    if (typeof v === "string") return pyString(v);
    if (Array.isArray(v)) return "[" + v.map(dump).join(", ") + "]";
    return "{" + Object.keys(v).sort().map((k) => pyString(k) + ": " + dump(v[k])).join(", ") + "}";
  };
  return dump(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/'/g, "\\u0027");
}

/** The slot forms the template step uses: a value as JSON, or the JSON text of its JSON text; every backtick escaped. */
export const SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*(\|\s*tojson\s*)?\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

export function renderWrap(inputs, wrap = parts.proposal_check_wrap) {
  const template = wrap.template.replace(/\{#[\s\S]*?#\}/g, "");
  assert.doesNotMatch(template.replace(SLOT, ""), /\{\{|\{%|\{#/, "the template step holds only the slot form");
  return template.replace(SLOT, (_m, name, twice) => {
    assert.ok(Object.hasOwn(inputs, name), `the slot ${name} has an input`);
    const once = tojson(inputs[name]);
    return (twice ? tojson(once) : once).replace(/`/g, "\\u0060");
  });
}

/**
 * Runs the extract step as the runtime's ExtractValueFromJsonStep does for a
 * text it reads whole: one strict JSON text without a code fence, then one jq
 * program per output; a program that fails or answers null leaves the output at
 * its default.
 */
export function extract(text, step = parts.proposal_check, invalidJson = false) {
  assert.equal(text.includes("```"), false, "the check is given no code fence");
  if (!invalidJson) JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    let answer = null;
    try {
      answer = JSON.parse(execFileSync("jq", ["-c", step.output_values[output.title]], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }));
    } catch (error) {
      if (error.code === "ENOENT") assert.fail("These tests require jq on PATH.");
      if (invalidJson) assert.equal(error.stdout, "");
      answer = null;
    }
    if (invalidJson) assert.equal(answer, null);
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

/** Renders an output message step's `{{ name | tojson }}` slots. */
export function renderMessage(step, inputs) {
  return step.message
    .replace(/\{#[\s\S]*?#\}/g, "")
    .replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\}\}/g, (_m, name) => JSON.stringify(inputs[name]));
}

/** Each field as the site stores it: a list of items, with the parts of its own that an item has. */
export const itemsOf = (fields) => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name,
  Array.isArray(value) ? value : [name === "body" ? { value, summary: "", format: "basic_html" } : { value }]]));
