# Drupal Agent

This WayFlow leaf agent edits one Drupal node. Read the repo guidance and the `read_node` and `compose_change` instructions in `cinatra/oas.json`.

## Review and repair

`read_node` uses `drupal_node_get`. `read_binding` then reads the state of the page that the write is bound to. Only `compose_change` proposes values. It hands over every requested change, except one that is too vague, also for a value that the page already has or a field that the agent cannot change. The check then drops or refuses it. It sets `publish` only for an explicit user request to publish this page.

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

The caller parses the final message in `task.history`. A run that saved something has an empty `reason`. A run that ends without a change says so in `reason`. The diff compares the values read with the values sent. For an unpublished page, `changes` holds what was sent even if Drupal formats it differently. Publish-only and unchanged results have an empty diff.

## Writes

- Each run makes one write, bound to the page as it was read. `read_binding` reads the values and the `binding` with `drupal_node_read_for_edit` before the check. The check refuses when an old value of the review differs from that read. The name of the page in the review and in the snapshot comes from that read too, on every run. The site refuses the write when the page changed since.
- `update_page` saves a change to an unpublished page with `drupal_node_update`. `change_public_page` changes a public page, or saves a change to a draft and publishes it in one save. `publish_page` publishes the unchanged draft. Both use `drupal_node_publish`.
- When a draft goes public, the page snapshot is built from `stored_fields`, not from the list of the model. It holds every text field that the site returned with text, as it will be. A field that the site does not return, for example one that the account may not view, is not in it.
- `stored_fields` of that read holds the parts of each field as they are stored. `exact` in `proposal_check` is the one rule for them: a field that changes, or that goes public with the page, has exactly one part, and its `value` is the text of the review. Beside `value` only the name of the `format` and an empty `summary` may stand there. So several values, a second value such as the end of a date range, and a summary with words are refused. `fields` and `stored_fields` must agree.
- A field without a part is empty: it can go public, but it cannot change, because the connector does not fill it. A field whose parts have no `value`, for example a tag, an image, a file, a link or a postal address, can go public without being in the review, with its words: for example an address, or the alternative text of a picture. A change of it is refused. The same holds for `promote` and `sticky`, which no change can name.
- The review shows words only, so the check takes nothing out of a text and decodes nothing. `pieces` in `proposal_check` cuts a body at the exact texts of its tags. Two kinds of piece can be shown. A plain piece is `<p>`, `<li>` or `<h1>` to `<h6>` without attributes, words without `<`, `&` or an invisible character, and the closing tag; or the tags `<ul>` and `</ul>`; or loose words in a quote. The other kind is `stays`: a paragraph, item or heading with bold or italic words (`<strong>`, `<b>`, `<em>`, `<i>`), and the tags of a numbered list or a quote. A list item stands in `<ul>` or `<ol>`. A body without any tag can be shown when it is one line without `&`.
- Every other piece is `odd`: a link, a picture, a comment, a character written as a code such as `&nbsp;`, and so on. A changed body is refused when the old or the new text has an odd piece. This is the same for a public page, for a draft that goes public and for a draft that stays a draft. A publication is also refused when the unchanged body that goes public has one. A change of only the title or another field, without a publication, does not check the body. The sentence of the refusal names the first odd piece.
- A body with a piece that `stays` changes, in public and in a draft, only by `replaced`: the same number of pieces in the same order, and each one is unchanged or a plain piece with other words in the same tag.
- `told` compares the words. A change that makes no difference in them, such as white space between paragraphs, is refused.
- `readable` in `proposal_check` reads the stored `format` of the body. Tags in a body are its form only in `full_html`, and in `basic_html` and `content_format` without `<h1>`, `<b>` and `<i>`, and without a line break between the words of a part or at the edge of a heading, a list item, `<strong>` or `<em>`. Drupal takes the three tags out in these two, and it can turn such a line break into a tag. With any other format, or none, a body with tags is refused when it changes or goes public. `restricted_html` is one of them, because Drupal takes `<p>` out there. The names and the lists of tags are those that Drupal and Drupal CMS ship. A site that changed one of these formats is not covered.
- The check looks at the finished excerpts (`shown`) before it answers. It joins none of them. More than 200 of them are refused, because the page view reads no more. `anchors` compares at most 200 parts on a side, so in a longer stretch between two changes every part can count as changed. An excerpt with the same words on both sides is refused too, for example a paragraph that becomes a heading: the page view has no way to show it.
- The page view draws a line break in a field as a space. So a field keeps its line breaks and unusual white space when it changes (`rebroken`), and only the words between two of them change.
- The title and every `field_` are in the review exactly as they are stored, with any tags as text. An invisible character in one of them is refused when that field changes, in the old and in the new text, or when the page goes public.
- The connector answers a refused write as `ok: false` with a sentence. `write_result` takes only the boolean `ok: true` as saved. `write_refuse_run` fails the run with that sentence, or with a sentence of its own when the answer has none.
- Never send status, create a node or write a page without its binding. A failed call stops the run. A write that could not be verified may have been saved. Inspect the page before retrying.

## Timeout

The A2A client in `chat/route.ts` uses `timeoutMs: 600_000` (10 minutes). This covers a full read, review and write cycle including any LLM latency. Do not reduce this timeout without verifying that all Drupal MCP operations complete well within the new limit.

## Local dev URL

Default WayFlow agent URL: `http://localhost:3020`. Start with:

```bash
docker compose --profile drupal up -d
```

Override via `DRUPAL_CONTENT_EDITOR_A2A_URL` in `.env.local` (e.g. `http://wayflow-drupal-content-editor:3020` when Cinatra itself runs inside Docker).
