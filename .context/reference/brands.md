# Brand kits

Open **Brand kits** in the sidebar or go to `/brands`. Select a workspace, then choose **New brand kit**.
Start from scratch, extract a readable canvas, or confirm permission to import a public website. Canvas and website
proposals open in the editor for review. A website contributes CSS colors, named families, sizes and spacing.
It does not copy page content, logos or font files. Upload logo variants and images in the picker. Name each
variant by intended use. The workspace's fonts and published component library are available in the editor.

Save the first version and choose **Apply kit**. An independent copy stays editable on the destination. A link
pins exactly the chosen version. Both install native canvas tokens, theme overrides, components, destination
copies of images and a `brand-kit` guide for Orbit. Existing frames that use those tokens or components follow
their values. Hardcoded frame styles are left alone.

For a linked update, open the canvas menu on Home, choose **Apply brand kit**, then **Review version**.
Compare a frame that uses the changed tokens with its proposed appearance. The preview uses the frame's
current HTML and components. It shows token changes only, including theme overrides and aliases. Choose another
matching frame from the frame menu. The list also shows changes to the link, guide and components.

When changing versions of the same linked kit, **Keep local** preserves a customized token, including all
its theme values or a local deletion. **Use kit** takes the incoming token or removes it if the kit dropped it.
Kept differences can appear again on later updates. A conflicting guide, component or invalid alias still
blocks the update. Components removed from the kit stay local. If the canvas changes during review, choose
**Review again** to load the latest state. Choices reset to **Keep local**.

## Scope and setup

- Normal server startup applies `0095_brands.sql`. No add-on is required. Website proposals use the existing
  public website importer and its Chromium setup. Application requires the standard server-backed canvas store.
- Personal kits and uploads are private to the member in that workspace. A self-hosted personal space has no
  workspace. Organization publication follows the workspace library policy. Platform publication requires an
  instance admin. A new version keeps its visibility. Copy a kit to change its audience.
- Hosted sessions and MCP credentials use their validated organization. Publishing shares listed images with
  kit readers. Applying shares the installed content with the destination's readers. Original canvases stay private.
- `GET /api/tondo/brands/versions` lists permitted versions. The catalog accepts pinned versions for new canvases
  from templates and lessons. The editor uses `review` and `apply` for existing canvases.
- MCP clients use `list_brand_kits`, `get_brand_kit`, `get_brand_asset`, `review_brand_kit`, `apply_brand_kit`
  and `check_brand_consistency`. On an independent installation pass `workspace_id` for workspace kits.
  Use the review token only after the user approves the proposed changes.
