-- Stop all older writers before upgrading. External actors own their own HTML.
DO $$
BEGIN
  IF EXISTS (SELECT FROM canvases WHERE frame_store = 'actor') THEN
    RAISE EXCEPTION 'Move actor canvases back with the previous release before upgrading. See docs/tondo-upgrade.md';
  END IF;
END $$;
--> statement-breakpoint
-- Rewrite only the reserved markup vocabulary, including CSS selectors,
-- embedded templates and metadata. Never rename free-form brand names or hosts.
CREATE FUNCTION pg_temp.tondo_markup(s text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT regexp_replace(
    regexp_replace(
      regexp_replace(s, '\mdata-doop-', 'data-tondo-', 'gi'),
      '\mdoop-(use|github-screen|github-placeholder|sync-page|import-source|height)\M',
      'tondo-\1', 'gi'),
    'dataset\.doop([A-Z])', 'dataset.tondo\1', 'g')
$$;
--> statement-breakpoint
-- All substitutions only change ASCII, so this delta also preserves JS UTF-16
-- lengths for frames containing emoji. Element IDs and component counts stay put.
WITH converted AS MATERIALIZED (
  SELECT id, pg_temp.tondo_markup(html) AS markup FROM frames WHERE html ILIKE '%doop%'
)
UPDATE frames f SET html = c.markup,
  html_length = f.html_length + length(c.markup) - length(f.html)
FROM converted c WHERE f.id = c.id AND f.html <> c.markup;
--> statement-breakpoint
UPDATE frame_versions SET html = pg_temp.tondo_markup(html) WHERE html ILIKE '%doop%';
--> statement-breakpoint
UPDATE comments SET selector = pg_temp.tondo_markup(selector), snippet = pg_temp.tondo_markup(snippet)
WHERE selector ILIKE '%doop%' OR snippet ILIKE '%doop%';
--> statement-breakpoint
UPDATE property_edits SET inverse = pg_temp.tondo_markup(inverse) WHERE inverse ILIKE '%doop%';
--> statement-breakpoint
UPDATE components SET
  template = pg_temp.tondo_markup(template), css = pg_temp.tondo_markup(css),
  raw_css = pg_temp.tondo_markup(raw_css), head = pg_temp.tondo_markup(head::text)::jsonb,
  props = pg_temp.tondo_markup(props::text)::jsonb, slots = pg_temp.tondo_markup(slots::text)::jsonb,
  history = pg_temp.tondo_markup(history::text)::jsonb, code = pg_temp.tondo_markup(code::text)::jsonb
WHERE concat_ws(' ', template, css, raw_css, head, props, slots, history, code) ILIKE '%doop%';
--> statement-breakpoint
UPDATE component_revisions SET
  template = pg_temp.tondo_markup(template), raw_css = pg_temp.tondo_markup(raw_css),
  head = pg_temp.tondo_markup(head::text)::jsonb, props = pg_temp.tondo_markup(props::text)::jsonb
WHERE concat_ws(' ', template, raw_css, head, props) ILIKE '%doop%';
--> statement-breakpoint
UPDATE library_components SET
  template = pg_temp.tondo_markup(template), css = pg_temp.tondo_markup(css),
  raw_css = pg_temp.tondo_markup(raw_css), head = pg_temp.tondo_markup(head::text)::jsonb,
  props = pg_temp.tondo_markup(props::text)::jsonb, slots = pg_temp.tondo_markup(slots::text)::jsonb,
  code = pg_temp.tondo_markup(code::text)::jsonb
WHERE concat_ws(' ', template, css, raw_css, head, props, slots, code) ILIKE '%doop%';
--> statement-breakpoint
DROP FUNCTION pg_temp.tondo_markup(text);
