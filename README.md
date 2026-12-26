# Drupal Agent

Edit Drupal content from plain-language instructions. The agent reads the page once. A model proposes field values and flags an explicit request to publish. One fixed step checks those values and builds both the page snapshot and the write arguments. The application shows the approved change on the publish card.

- For an unpublished page, the agent sends the reviewed fields with `drupal_node_update`. Editing and publishing takes two steps, each with its own release. A publish-only request uses just `drupal_node_publish`.
- For a published page, the agent saves an unpublished draft revision of the SAME node with `drupal_node_create_draft_revision`. Even if you ask to publish the change, it stays in the draft. The connector checks the saved revision. The agent does not read the page again itself.

The agent cannot empty a field. It refuses missing titles, malformed entries, duplicate fields and unknown field names before review. If the site omits the body, you can still edit other fields. A review remark starts a new run that checks the revised proposal. A correction never requests publication.

**Install.** Install from the Cinatra marketplace and use the Drupal connector configured in your workspace.

**Configuration.** Each call's `instanceId` selects a connected Drupal site. One agent installation serves multiple sites.

**Usage.** Supply `instanceId`, `nodeId` (numeric ID) and `instructions` as strings. Optional `nodeBundle` and `nodeStatus` hints cannot override the actual read. The agent returns `nodeId`, `changes` and an empty `reason` on success.

**Development.** Start the local stack with `docker compose --profile drupal up -d`. The default agent port is 3020. Override it via `DRUPAL_CONTENT_EDITOR_A2A_URL` in `.env.local`.

**API contract.** Each entry in `changes` contains `field`, `before` and `after`. For an unpublished page, `changes` holds what was sent. For a protected draft the same diff supplies the expected and proposed values. Empty `changes` means no edit was needed or only publication was requested.

**Troubleshooting.** A refused edit ends the run as failed with the reason. Protected edits require the Cinatra Drupal module, an authorized Content Moderation transition to a non-default unpublished draft and exact revision reads. A refusal after dispatch may leave a draft. Inspect it before retrying. A failed call stops the run, so a reviewed change that saved nothing ends the run as failed, never as an empty diff.

## Works with

- Drupal

## Capabilities

- Edit a node from plain-language instructions
- Save published-page edits as a draft revision of the same node, or refuse before any write
- Preserve fields not requested for change
- Return before-and-after field diffs
- Use any connected Drupal site
