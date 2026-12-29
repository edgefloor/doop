# Versioned templates

## First use

Run `bun run setup` in a new checkout. Start Tondo normally. The server applies
`0096_templates.sql` at boot. Keep both the database and configured Tondo asset storage
persistent. Templates work without add-ons, Brand Kits or Learn.

1. Open a canvas you own and add a frame. From its dashboard menu, choose **Save as template**.
2. Select the pages and frames, give the template a title and choose its visibility. Use a frame’s
   image button for a cover or upload an image. Review the content, including guidelines, tokens,
   linked resources and any design text, before sharing. Add tags, a category, a description and
   optional versioned references as needed.
3. Open **Templates** in the sidebar, or choose **Start from a template** beside **New canvas**.
   Search or filter, then open a template. Compare versions, expand the cover and review frames by
   page. Each version remembers its selection while the dialog is open. Name the canvas and choose
   **Create private copy**. Going back to Templates restores the gallery search and filters.
4. To update the template, use **Save as template** again and select an existing publication.
   Earlier versions remain available. Existing copies stay independent.

When publishing or copying, all pages and frames start selected. **Clear** lets you start with
an empty selection. A gallery match inside a large template carries the matching term into its
preview. Search filters the list without changing the selection. **Only matches** starts a subset
from a full selection. **Select shown** and **Clear shown** apply just to results. The counts
include selections outside the search. Removing a frame used to generate a new cover also clears that cover.
A partial publication or copy keeps all tokens and guidelines. It includes selected component mains,
components used by the selection (including hidden swaps), their nested dependencies and referenced
assets. Ordinary HTML attributes such as `component` on a `div` do not pull in a definition. Prototype
links to omitted frames are removed. If a copy response is lost, retry in the same dialog with the
same settings. Selecting the same pages and frames in a different order or switching back to the
default kit and mode recovers the original copy.

## Access and storage

- A personal template belongs to its publisher in the current workspace or personal space.
  Organization publishing requires a workspace owner or administrator. Platform publishing
  requires a Tondo instance administrator. The source must belong to the publisher.
- Hosted requests use the active Whop organization. Copies start private in that organization.
  On an independent installation, choose the workspace in Templates to see its catalog.
  Copies go to personal space because the workspace root is shared. If workspace policy requires
  a shared destination, the server refuses the copy.
- The publisher sends the reviewed IDs and sets `selection.wholeCanvas` only when every page and
  frame is selected. Including unused components requires this flag and a matching live inventory,
  or omitting `selection` to publish the entire current canvas. Deleting an excluded frame cannot
  broaden a subset.
- Each version stores a detached design and its own file manifest. A copy receives fresh
  identifiers and assets. Editing or deleting the source leaves published versions intact.
  Public external resources still depend on their hosts. The hosted Community gallery stays disabled.
- `GET /api/tondo/templates/:id/:version/preview` checks visibility and returns the published page
  and frame inventory and whether workspace policy allows private copies. Pass those version-specific
  IDs as `selection.pageIds` and `selection.frameIds` when instantiating a subset. Omit `selection`
  for a full copy. The server checks permissions again at creation.
- `mountTemplateRoutes` registers `catalog.templates`. Learn can list versions through
  `GET /api/tondo/templates/versions` and call `instantiate` with an exact id, version, name and
  request ID. Retry the same input and request ID for the same member and workspace to recover
  a completed copy. The optional lesson ID and version are metadata, with no lesson access grant.
- With `catalog.brands` registered, the picker offers published kits. A launch can override the
  template’s default kit and choose linked or copy mode. Missing or inaccessible versions fail
  explicitly. A standalone server can publish and launch unbranded templates.
