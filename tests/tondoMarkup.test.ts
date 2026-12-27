import { PGlite } from '@electric-sql/pglite'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { expect, it } from 'vitest'
import { reviveLostUses } from '../shared/componentEngine.ts'

it('upgrades the pre-Tondo schema, retaining user copy, historical markup and component links', async () => {
  const migrations = readMigrationFiles({ migrationsFolder: 'server/db/migrations' })
  const db = new PGlite()
  try {
    for (const migration of migrations.slice(0, 91)) await db.exec(migration.sql.join('\n'))
    const upgrade = () => db.exec(migrations[91]!.sql.join('\n'))
    await db.exec(`INSERT INTO canvases (id,name,created_at,updated_at,frame_store) VALUES ('c','Doop',1,1,'actor')`)
    await expect(upgrade()).rejects.toThrow('Move actor canvases back')
    await db.exec('UPDATE canvases SET frame_store = NULL')
    const old = '<meta name="doop-sync-page"><doop-use component="Card" data-doop-id="abcdef">Doop 🌕</doop-use>'
    const expected =
      '<meta name="tondo-sync-page"><tondo-use component="Card" data-tondo-id="abcdef">Doop 🌕</tondo-use>'
    await db.query(
      `INSERT INTO frames (id,canvas_id,name,x,y,width,height,html,html_length,created_at,updated_at,updated_by)
      VALUES ('f','c','Doop',0,0,320,240,$1,$2,1,1,'user')`,
      [old, old.length],
    )
    await db.exec(`INSERT INTO frame_versions (id,frame_id,canvas_id,html,width,height,saved_at,saved_by)
      VALUES ('v','f','c','<p data-doop-name="Doop">https://doop.example</p>',320,240,1,'user');
      INSERT INTO components (id,canvas_id,name,description,template,css,raw_css,head,props,slots,rev,created_at,updated_at,updated_by)
      VALUES ('card','c','Card','','<b data-doop-part="label">Doop</b>','[data-doop-part]{}','','["<meta name=doop-import-source>"]','[]','[]',1,1,1,'user');
      INSERT INTO component_revisions (canvas_id,component_id,rev,template,raw_css,head,props,saved_at,saved_by)
      SELECT canvas_id,id,rev,template,raw_css,head,props,1,'user' FROM components;
      INSERT INTO library_components (canvas_id,id,name,description,template,css,raw_css,head,props,slots,rev,published_at,published_by)
      SELECT canvas_id,id,name,description,template,css,raw_css,head,props,slots,rev,1,'user' FROM components;`)
    await upgrade()
    await upgrade()
    expect((await db.query('SELECT name,html,html_length FROM frames')).rows).toEqual([
      { name: 'Doop', html: expected, html_length: expected.length },
    ])
    expect((await db.query('SELECT html FROM frame_versions')).rows).toEqual([
      { html: '<p data-tondo-name="Doop">https://doop.example</p>' },
    ])
    const templates = await db.query(`SELECT template, head FROM components UNION ALL
      SELECT template, head FROM component_revisions UNION ALL SELECT template, head FROM library_components`)
    expect(templates.rows).toEqual(
      Array(3).fill({ template: '<b data-tondo-part="label">Doop</b>', head: ['<meta name=tondo-import-source>'] }),
    )
  } finally {
    await db.close()
  }
}, 30000)

it('recovers the old markup inside a base64 missing-component placeholder', () => {
  const source = Buffer.from('<doop-use component="Card" data-doop-id="abcdef">Doop</doop-use>').toString('base64url')
  expect(reviveLostUses(`<div data-tondo-lost-use="${source}">Missing</div>`)).toBe(
    '<tondo-use component="Card" data-tondo-id="abcdef">Doop</tondo-use>',
  )
})
