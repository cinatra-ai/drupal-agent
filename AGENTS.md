# Drupal Agent

This WayFlow leaf agent edits one Drupal node. Read the repo guidance and the `read_node` and `compose_change` instructions in `cinatra/oas.json`.

## Review and repair

`read_node` uses `drupal_node_get`. `read_binding` then reads the state of the page that the write is bound to. Only `compose_change` proposes values. It sets `publish` only for an explicit user request to publish this page.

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

- Each run makes one write, bound to the page as it was read. `read_binding` reads the values and the `binding` with `drupal_node_read_for_edit` before the check. The check refuses when an old value of the review differs from that read. The name of the page in the review and in the snapshot comes from that read too, on every run. The site refuses the write when the page changed since.
- `update_page` saves a change to an unpublished page with `drupal_node_update`. `change_public_page` changes a public page, or saves a change to a draft and publishes it in one save. `publish_page` publishes the unchanged draft. Both use `drupal_node_publish`.
- When a draft goes public, the page snapshot is built from the values of `read_binding`, not from the list of the model. It holds every field that the site returned with text of its own, as it will be. A field that the site does not return, for example one that the account may not view, is not in it. References, files, links, and the switches `promote` and `sticky` are not in it.
- For a changed body that goes public, `strict` in `proposal_check` first compares the whole old and the whole new body with one written form: text, a list of element names, attributes that are a name, a quoted value or a bare value, comments without `<` or `>`, and frames without content. A body in any other form is refused. So a `<` inside a quoted attribute, such as a picture caption stored as `data-caption="A <em>b</em>"`, or an older element such as `<font>`, `<center>`, `<strike>` or `<big>` blocks every public change of that body, also in another paragraph. The change can still be saved in a draft.
- Then `parts` cuts both bodies at the exact texts `<p>`, `<li>`, `<h1>` to `<h6>` and their closing tags. A block is text only when it is an opening tag, words without `<`, and the closing tag. Every other piece, such as a picture, a link or the edge of a list, must stay as it is and in the same order. The blocks may change in only one of the places between these pieces, so no words can move past one. For changes in two places the run ends with a sentence that tells the person to ask for each change in a request of its own.
- `open` reads the tags before the changed place. They must close in the order in which they opened, and only `div`, `section`, `article`, `main`, lists and tables may still be open there. A change inside any other element, such as a link or a quote, is refused. The attributes of the open elements are not in the review.
- The read does not say whether a field holds plain text or HTML. So the title and every `field_` are in the review exactly as they are stored, with any tags as text. The same is true for a body when a draft goes public, if it is not in the written form of `strict` or its tags do not close in order. So plain text such as `Use the <code> element` is shown whole. Plain text with tags that do close in order is read as markup.
- The connector answers a refused write as `ok: false` with a sentence. `write_result` takes only the boolean `ok: true` as saved. `write_refuse_run` fails the run with that sentence.
- Never send status, create a node or write a page without its binding. A failed call stops the run. A write that could not be verified may have been saved. Inspect the page before retrying.

## Timeout

The A2A client in `chat/route.ts` uses `timeoutMs: 600_000` (10 minutes). This covers a full read, review and write cycle including any LLM latency. Do not reduce this timeout without verifying that all Drupal MCP operations complete well within the new limit.

## Local dev URL

Default WayFlow agent URL: `http://localhost:3020`. Start with:

```bash
docker compose --profile drupal up -d
```

Override via `DRUPAL_CONTENT_EDITOR_A2A_URL` in `.env.local` (e.g. `http://wayflow-drupal-content-editor:3020` when Cinatra itself runs inside Docker).
