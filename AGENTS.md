# Drupal Agent

This WayFlow leaf agent edits one Drupal node. Read the repo guidance and the `read_node` and `compose_change` instructions in `cinatra/oas.json`.

## Review and repair

`read_node` uses `drupal_node_get`. The agent does not read the page again itself. Only `compose_change` proposes values. It sets `publish` only for an explicit user request to publish this page.

`cinatra.lifecycle.repairCapable` lets Cinatra dispatch a new run with reviewer findings in `instructions` once the installed template carries that declaration. Change only fields named in actionable findings. A correction or reviewer finding never requests publication. Skip review and writes when nothing changes and no publication is due.

`proposal_check` checks the proposal and builds both the write inputs and the single page snapshot. Keep the two together. `file_page` passes its review targets directly to `page_review_gate`. The application shows the approved change on the publish card. Each write needs its own release.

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

All fields are strings. Caller `nodeStatus` and `nodeBundle` are hints only: the read supplies the actual status and bundle. The agent reads these from the most recent user message in the conversation history instead of named DFE inputs (per WayFlow's `A2AAgent.input_descriptors = []` convention).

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

The caller parses the final message in `task.history`. Successful runs have an empty `reason`. The diff compares the values read with the values sent. For an unpublished page, `changes` holds what was sent even if Drupal formats it differently. Publish-only and unchanged results have an empty diff.

## Writes

- For an unpublished page, send only changed fields to `drupal_node_update`. Editing and publishing takes two steps, each with its own release. Run `drupal_node_publish` alone if only publication is needed. When a draft goes public, the page snapshot holds all text that was read, as it will be, not only the changes. Pictures, references and other fields are not in it. The snapshot holds words, so `proposal_check` refuses a change that goes public, on a draft or a public page, when it changes the pictures of a field or adds a paragraph, list item or heading without words. The connector answers a failed draft write with an error, which ends the run. `update_result` and `publish_result` also end it when an answer states `ok: false` or `success: false`.
- For a published page, `read_binding` reads the page state with `drupal_node_read_for_edit` before the check. The check refuses when the old value of a changed field differs from that read. After the release, `change_public_page` sends `fieldsJson` and `expectedBindingJson` to `drupal_node_publish`. The change is public at once. The connector answers a refused write as `ok: false` with a sentence; `public_result` reads it, and `write_refuse_run` fails the run with that sentence.
- Never send status, create a node or write a public page without its binding. A failed call stops the run. A write that could not be verified may have been saved. Inspect the page before retrying.

## Timeout

The A2A client in `chat/route.ts` uses `timeoutMs: 600_000` (10 minutes). This covers a full read, review and write cycle including any LLM latency. Do not reduce this timeout without verifying that all Drupal MCP operations complete well within the new limit.

## Local dev URL

Default WayFlow agent URL: `http://localhost:3020`. Start with:

```bash
docker compose --profile drupal up -d
```

Override via `DRUPAL_CONTENT_EDITOR_A2A_URL` in `.env.local` (e.g. `http://wayflow-drupal-content-editor:3020` when Cinatra itself runs inside Docker).
