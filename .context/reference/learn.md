# Learn

## First use

1. Start Tondo normally. Migration `0098_learn.sql` runs on startup. A blank exercise works without a template, brand kit, AI connection or extra service. There are no sample courses.
2. Open `/learn/instructor` as a workspace owner, admin or instructor. An instance admin can also publish to the platform. On Whop, every publisher and learner needs an active seat in the selected organization.
3. Create a lesson. Choose its audience and a permanent, unique lowercase slug. Reuse course and module titles to group lessons. Smaller order numbers appear first. Save a draft, preview it, then publish. Put the stable `/learn/<slug>` link in the corresponding Whop lesson. Whop hosts video and community.
4. Sign in as a learner and open the link. Start opens a private canvas. In **Lesson**, connect Codex or another MCP client and copy each prompt in order. The prompt includes the canvas ID, starting materials and acceptance criteria. Match the published OpenAI model, effort and settings in the client.

## Permissions and progress

Learn appears in the sidebar for publishers and for members with a published lesson. On an independent installation, a workspace publisher reaches that workspace's members. Private attempts use personal canvases. If workspace policy requires shared storage, creation fails to protect the learner's work.

A database operator can grant teaching access to an existing workspace member by adding their `(workspace_id, user_id)` to `learn_instructors`. Delete the row to revoke the grant. Removing the member also removes the grant. This grants no additional canvas permissions. Only an instance admin can publish platform lessons.

Each publication adds an immutable version. Existing attempts retain their version and checklist. Resume opens the most recent attempt. Starting over creates a new canvas on the latest version and preserves earlier canvases. The frame count is live. Learners check the criteria and mark their own work complete. Instructors see counts of distinct learners who started or completed any version, without design links or individual results.

The editor loads a lesson only for the attempt owner. The instructor dashboard reads available template and kit versions through the shared resource catalog. Publishing or launching with an unavailable pin fails explicitly. Register both providers on the same per-app catalog when combining features.
