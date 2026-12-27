# Drupal Agent

Edit Drupal content from plain-language instructions. The agent reads the page once. A model proposes field values and flags an explicit request to publish. A fixed step checks them and builds the page snapshot and write arguments. The publish card shows the approved change.

- For an unpublished page, the agent sends the reviewed fields with `drupal_node_update`. Editing and publishing takes two steps, each with its own release. A publish-only request uses just `drupal_node_publish`; its review shows the whole text.
- For a published page, the agent saves an unpublished draft revision of the SAME node with `drupal_node_create_draft_revision`. Even if you ask to publish the change, it stays in the draft. The connector checks the saved revision.

The agent cannot empty a field. It refuses missing titles, malformed entries, duplicate fields and unknown field names before review. If the site omits the body, you can still edit other fields. A review remark starts a new run that checks the revised proposal. A correction never requests publication.

**Install.** Install from the Cinatra marketplace and use your workspace's Drupal connector.

**Configuration.** Each call's `instanceId` selects a connected Drupal site.

**Usage.** Supply `instanceId`, `nodeId` (numeric ID) and `instructions` as strings. Optional `nodeBundle` and `nodeStatus` hints cannot override the actual read. The agent returns `nodeId`, `changes` and an empty `reason` on success.

**Development.** Start the stack with `docker compose --profile drupal up -d`. The default agent port is 3020. Override it with `DRUPAL_CONTENT_EDITOR_A2A_URL`.

**API contract.** Each entry in `changes` contains `field`, `before` and `after`. It holds what was sent. Empty `changes` means no edit was needed or only publication was requested.

**Troubleshooting.** A refused edit ends the run as failed with the reason. Protected edits require the Cinatra Drupal module, an authorized Content Moderation transition to a non-default unpublished draft and exact revision reads. A refusal after dispatch may leave a draft. Inspect it before retrying. A failed call stops the run, so a reviewed change that saved nothing ends the run as failed, never as an empty diff.

## Works with

- Drupal

## Capabilities

- Edit a node from plain-language instructions
- Save published-page edits as a draft revision of the same node, or refuse before any write
- Keep all other fields and return before-and-after field diffs
