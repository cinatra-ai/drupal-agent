# Drupal Agent

Edit Drupal content from plain-language instructions. The agent reads the page once. A model proposes field values and flags an explicit request to publish. A fixed step checks them and builds the page snapshot and write arguments. The publish card shows the approved change.

For an unpublished page, the agent sends the reviewed fields with `drupal_node_update`. An edit that also publishes is one save with `drupal_node_publish`. When a draft goes public, the review shows the title, the body and every other field that is stored as one text. A field with several values, a second value or a summary is not changed and stops a publication. Every other field, such as a tag, an image, a file, a link or an address, can go public without being in the review, with its words, for example the alternative text of a picture. The agent does not change such a field. The agent does not publish a page, and does not change its body, when the body holds a part that the review cannot show, such as a link, when the body has tags in a text format that the review cannot read, or when more than 200 parts would have to be shown. This is the same for a public page and for a draft. The title and the other fields of such a page can still be changed when the agent does not publish it.

For a published page, the agent changes the public page with `drupal_node_publish`. The change is public at once. Every save happens only if the page is unchanged since the read.

The agent cannot empty a field. It refuses missing titles, malformed entries, duplicate fields and unknown field names before review. If the site omits the body, you can still edit other fields. A review remark starts a new run that checks the revised proposal. A correction never requests publication.

**Install.** Install from the Cinatra marketplace and use your workspace's Drupal connector.

**Configuration.** Each call's `instanceId` selects a connected Drupal site.

**Usage.** Supply `instanceId`, `nodeId` (numeric ID) and `instructions` as strings. Optional `nodeBundle` and `nodeStatus` hints cannot override the actual read. The agent returns `nodeId`, `changes` and an empty `reason` on success.

**Development.** Start the stack with `docker compose --profile drupal up -d`. The default agent port is 3020. Override it with `DRUPAL_CONTENT_EDITOR_A2A_URL`.

**API contract.** Each entry in `changes` contains `field`, `before` and `after`. It holds what was sent. Empty `changes` means no edit was needed or only publication was requested.

**Troubleshooting.** A refused edit ends the run as failed with the reason. The site needs the current Cinatra Drupal module. A write that could not be verified may have been saved. Inspect the page before retrying. A failed call stops the run, so a reviewed change that saved nothing ends the run as failed, never as an empty diff.

## Works with

- Drupal

## Capabilities

- Edit a node from plain-language instructions
- Change public pages after a review
- Keep all other fields and return before-and-after field diffs
