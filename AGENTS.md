# drupal-agent — AGENTS.md

Agent-specific guidance for `@cinatra/drupal-agent`. Read alongside the repo-root `AGENTS.md` and the agent instructions in `cinatra/oas.json` (the `load_node` node's `data.system`).

## Repair capability (cinatra-ai/cinatra#2046, #2286) — declared, inert until cinatra's pin advances

`package.json`'s `cinatra.lifecycle.repairCapable: true` means this template's own runs can be re-driven for a repair round-trip: when a reviewer requests changes on a node this agent already edited, cinatra core can dispatch a NEW run of this SAME template instead of escalating straight to a human. That dispatched run uses no new input shape — it is the ordinary `instanceId`/`nodeId`/`nodeBundle`/`nodeStatus`/`instructions` contract documented below, with `instructions` describing the reviewer's findings instead of a person's free-form request. `cinatra/oas.json`'s `load_node.data.system` has a "Repair-shaped tasks (reviewer findings)" section that tells the prompt how to recognize and act on that.

There is no producer-side code in this repo for repair, and none is needed: under cinatra's Path 2 design a repairing producer's own normal run execution IS the handler. Core supplies the CMS-generic glue either side of it — the task text it hands the run, and the completion adapter that reads the run's re-staged capture back into the repair record (`packages/agents/src/lifecycle-repair-cms-production-bridge.ts` in the cinatra monorepo, which keys on core's own outbox/snapshot-target rows and never on a package name).

**This declaration has no effect by itself.** It only starts doing anything once cinatra's pin for this package advances to a version carrying it — until then `repairCapable` is a harmless, unused label on the manifest. The `changes_requested` route resolves it from `agent_templates.lifecycle_config`, which is compiled from this block at install time.

**Repair rounds never widen what this agent writes.** A repair round is subject to the same rules as any other edit: one atomic protected same-node draft edit for a published node, only the fields the findings name, and never a publication. It also carries a no-content-write guard — when nothing named in the findings is actionable, or every requested value already matches the node, the agent makes NO Drupal content write at all (not even a draft revision) and returns the NO-CHANGE RESULT shape (empty `changes`, no `proposalId`). That guard is scoped to CONTENT writes: a user's explicit request to publish takes the road below (a reviewer finding is never a publish request).

## Agent role

A WayFlow `node`-type leaf agent. Receives natural language editing instructions and a Drupal node context, applies the changes via `drupal_*` MCP primitives, and returns a structured diff. Invoked via A2A blocking dispatch from `/api/drupal-widget/chat/route.ts`.

## A2A input contract

The caller (`chat/route.ts`) sends a single `user` message whose text is a JSON-stringified object:

```json
{
  "instanceId": "site-1",
  "nodeId": "42",
  "nodeBundle": "article",
  "nodeStatus": "published",
  "instructions": "Change the title to 'New headline' and fix the second paragraph."
}
```

All fields are strings. Caller `nodeStatus` and `nodeBundle` are hints only: the actual node read supplies the authoritative status/bundle to the write step. The agent reads these from the most recent user message in the conversation history — they are not injected as named DFE inputs (per WayFlow's `A2AAgent.input_descriptors = []` convention).

## A2A output contract

The agent emits a single final assistant message containing a JSON object:

```json
{
  "nodeId": "42",
  "reason": "",
  "changes": [
    { "field": "title", "before": "Old headline", "after": "New headline" },
    { "field": "body",  "before": "Old paragraph...", "after": "Fixed paragraph..." }
  ]
}
```

The caller (`chat/route.ts`) reads this from `task.history` (not `task.artifacts`) — WayFlow returns the conversation history in the `task` object; `task.artifacts` is not implemented. The caller JSON-parses the final assistant message text to extract `nodeId`, `changes` and the declared `reason`. A refusal carries no diff and names why no safe write occurred; ordinary success/no-change has an empty reason.

## Draft revision workflow (critical)

Published nodes must never be edited directly. The actual read determines the
status and bundle; caller hints cannot authorize a live-node update. The filed
page snapshot and existing human review still precede the write step.

For a real requested change to a published node, call
`drupal_node_create_draft_revision(instanceId,nodeId,fields,language,expectedFields)` once to request an
atomic edit of the same node. Never follow it with generic `drupal_node_update`,
which addresses the default node. The language comes from the actual read's
`langcode`, wired as `nodeLanguage`; an absent language cannot authorize a
published edit. The existing Cinatra module supplies the protected writer and
exact-revision reader through the site's maintained MCP profile. A successful
result carries independently stored `pendingDraft.fields` and the actual
`pendingDraft.revisionId`; before-values use the bound `pendingDraft.beforeFields`
and after-values use stored item values. `expectedFields` compares requested
fields to the earlier actual read and refuses a stale edit before writing. Before-write
refusals return a visible reason and no diff. A failure after writer dispatch
preserves the possible saved draft and inspection requirement; never claim zero
writes or retry automatically. No separate-node or live-edit fallback is allowed.

Unpublished nodes may use generic update after its actual-status guard. Repairs
keep the same field scope/no-change guard; publication still requires an explicit
user request. No direct REST or invented MCP revision-selector arguments.

## MCP primitives used

| Primitive | Purpose |
|---|---|
| `drupal_node_get` | Read current node content (uses search proxy — see connector AGENTS.md) |
| `drupal_node_create_draft_revision` | Request a protected SAME-node atomic edit in the exact read language, using existing module tools and independently stored draft readback |
| `drupal_node_update` | Apply unpublished-node field changes after actual-status validation |
| `drupal_node_read_for_edit` | Read the stored fields and the state that a publication is bound to |
| `drupal_node_publish` | Publish the reviewed page, only if the user explicitly requests it and the page is unchanged |

`load_node` names `drupal_node_get`, `drupal_node_update` and `drupal_node_create_draft_revision` in `metadata.cinatra.tools`. The application offers the step's model only the listed tools, and it uses a person's release on the publish card only for a tool that is listed. A tool that the step calls and the list does not name is refused, so a change to the step's tools changes the list too.

These are registered by `@cinatra-ai/drupal-connector` via `src/lib/mcp-server.ts`. The agent accesses them through Cinatra's MCP server (not directly).

## Publication

A request to publish takes a road of its own, with no model step after `compose_change`. That step says in `task` what the request asks for: `edit`, `publish` or `unclear`. Only `edit` and `publish` open a road that writes. Every other answer, a missing one included, writes nothing and ends with the question which of the two is meant; so does a request for a change and a publication together.

1. `read_binding` reads the stored fields and the state of the page.
2. `publication_check` builds the page snapshot from the stored fields. It refuses a page that the review cannot show and a page that is public already. Every field with a text format, not only `body`, is split into its blocks and checked in the same way. Paragraphs, headings, lists, quotes, bold and italic may stand inside each other at any depth: bold and italic tags are taken out, and each run of words between two other tags is one excerpt. Any other tag, a tag with an attribute, tags that do not close in order and an empty paragraph, heading, list or quote are refused by name. A field stored without a plain value (a picture with its alternative text, a reference to other content such as a paragraph, a layout section) is published but not shown; a link field is refused. The settings for the front page and for the top of lists (`promote`, `sticky`) are not shown either. A field that the site does not return, for example one that the connected account may not read, is not shown either. The flow does not name these fields to the person.
3. The person reviews the snapshot in the same review step as an edit, and then decides on the publish card, which shows the same snapshot. The snapshot also carries the state from step 1 under `cinatraCall`: the application passes an argument on only when the card shows it or a shown item contains it.
4. `publish_page` calls `drupal_node_publish` with the state from step 1. The site refuses a page that changed since.

A publication changes no text, so its `changes` list is always empty. A refusal by the check, or in the answer of the publishing call, ends the run as failed, with its sentence as the `reason`. A step that fails before that, for example because the site has no Cinatra module, ends the run with the application's own sentence.

## Timeout

The A2A client in `chat/route.ts` uses `timeoutMs: 600_000` (10 minutes). This covers a full read → protected atomic edit cycle including any LLM latency. Do not reduce this timeout without verifying that all Drupal MCP operations complete well within the new limit.

## Local dev URL

Default WayFlow agent URL: `http://localhost:3020`. Start with:

```bash
docker compose --profile drupal up -d
```

Override via `DRUPAL_CONTENT_EDITOR_A2A_URL` in `.env.local` (e.g. `http://wayflow-drupal-content-editor:3020` when Cinatra itself runs inside Docker).
