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
- When a draft goes public, the page snapshot is built from the values of `read_binding`, not from the list of the model. It holds every field that the site returned with text, as it will be. A field that the site does not return, for example one that the account may not view, is not in it. References, files, links, and the switches `promote` and `sticky` are not in it.
- `stored_fields` of that read holds the parts of each field as they are stored. A draft with a summary in one of them is not published, because the review does not show it. When these parts are missing, or a field with text has none, nothing is published.
- The review shows words only, so the check takes nothing out of a text and decodes nothing. `pieces` in `proposal_check` cuts a body at the exact texts of its tags. Two kinds of piece can be shown. A plain piece is `<p>`, `<li>` or `<h1>` to `<h6>` without attributes, words without `<`, `&` or an invisible character, and the closing tag; or the tags `<ul>` and `</ul>`; or loose words in a quote. The other kind is `stays`: a paragraph, item or heading with bold or italic words (`<strong>`, `<b>`, `<em>`, `<i>`), and the tags of a numbered list or a quote. A list item stands in `<ul>` or `<ol>`. A body without any tag can be shown when it is one line without `&`.
- Every other piece is `odd`: a link, a picture, a comment, a character written as a code such as `&nbsp;`, and so on. A public page is refused when its old or its new body has an odd piece and the body changes. A publication is refused when the body that goes public has one. A change of only the title or a field of a public page does not read the body. The sentence of the refusal names the first odd piece.
- On a public page, and when a draft goes public, a body with a piece that `stays` changes only by `replaced`: the same number of pieces in the same order, and each one is unchanged or a plain piece with other words in the same tag.
- In a draft that stays a draft, `fixed` lists the odd pieces, the pieces that stay, the list tags, and the loose words of a body with an odd piece. They must be equal byte for byte, white space included, in the same order. White space that stands alone counts too, unless it has only plain parts beside it, also at the start or end of the text. Plain paragraphs, headings and items may change, move and be added beside a plain one.
- `sealed` decides whether such a body is changed at all. Every other piece must be one complete tag from a short list of ordinary elements, and the words after it. So a script, a style, a comment, embedded media, an unknown element, or a paragraph inside an attribute refuses the whole body: there a `<p>` can be mere text.
- `told` compares the words. A change that makes no difference in them, such as white space between paragraphs, is refused.
- The read does not say whether a text is plain text or HTML. So the title and every `field_` are in the review exactly as they are stored, with any tags as text. An invisible character in them is refused.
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
