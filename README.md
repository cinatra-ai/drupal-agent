# Drupal Agent

Edit Drupal content from plain-language instructions. The agent reads the page once. A model proposes field values and flags an explicit request to publish. A fixed step checks them and builds the page snapshot and write arguments. The publish card shows the approved change.

For an unpublished page, the agent sends the reviewed fields with `drupal_node_update`. An edit that also publishes is one save with `drupal_node_publish`. When a draft goes public, the review shows every field that the site returns. The agent refuses to publish a page, or change its public body, when the body holds more than plain paragraphs, headings and bullet lists, such as a link. In a draft, such parts must stay as they are.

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
