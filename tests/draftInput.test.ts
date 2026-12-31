import { expect, it } from 'vitest'
import { inspectDraft } from '../server/resident/draftInput.ts'

const script = (source: string) => inspectDraft('code_mode', source)

it('recognizes work in unfinished helpers without targeting frames or evaluating code', () => {
  expect(script('const sheet = `.card { color: red')).toEqual({ kind: 'styles' })
  expect(script('store("jar", `<svg viewBox="0 0 12 12"><path d="M')).toEqual({ kind: 'illustration' })
  expect(script('const html = `<main>Hi ${name}</main>`')).toEqual({ kind: 'layout' })
  expect(script('// await tools.set_frame_html({frame_id:"a",html:"<p>private</p>"})')).toBeUndefined()
  expect(inspectDraft('workspace_exec', '<main>private')).toBeUndefined()
})

it('uses only activity and placement from a partial creation, never the unfinished content', () => {
  const box = { width: 402, height: 874, x: 120, y: 80, pageId: 'p' }
  const input = JSON.stringify(box).slice(0, -1) + ',"html":"<main>Private'
  for (const draft of [script('await tools.create_frame(' + input), inspectDraft('create_frame', input)]) {
    expect(draft).toEqual({ kind: 'layout', creates: [box] })
  }
  expect(script('const frame_id="a"; await tools.set_frame_html({frame_id, html:`<div>Private')).toEqual({
    frameId: 'a',
    kind: 'layout',
  })
  expect(script('await tools.append_frame_html({frame_id:load("id"),html_chunk:`<svg>Private')).toEqual({
    kind: 'illustration',
  })
  expect(script('await tools.edit_frame_html({frame_id:"a",new_str:"<p>edit')).toEqual({ frameId: 'a', kind: 'layout' })
})

it('does not move the cursor on ambiguous targets', () => {
  for (const src of [
    'await tools.set_frame_html({frame_id:"a',
    'await tools.set_frame_html({frame_id:load("a"),html:"<main>secret</main>"})',
    'await tools.set_frame_html({frame_id:"a",...more,html:"<main>secret</main>"})',
    'await tools.set_frame_html({frame_id:"a",frame_id:"b",html:"<main>secret</main>"})',
    'const tools = other; await tools.set_frame_html({frame_id:"a",html:"<main>secret</main>"})',
    'if(false) await tools.set_frame_html({frame_id:"a",html:"<main>secret</main>"})',
    'store("helper", `await tools.set_frame_html({frame_id:"a",html:"<main>secret</main>"})`)',
  ])
    expect(script(src) ?? {}).not.toHaveProperty('frameId')
})

it('counts direct calls and fixed batches before the script or strings finish', () => {
  const box = { width: 402, height: 874 }
  const partial = 'tools.create_frame({name,width:402,height:874,html:`<main>Private'
  for (const start of [
    'for (const name of ["One","Two","Three"]) { const {id} = await ',
    'const names = ["A","B","C"]; await Promise.all(names.map(async name => await ',
    'for (let i=0; i<3; i++) { await ',
    'const names=["A","B","C"]; for (let i=0; i<names.length; i++) { await ',
  ]) {
    expect(script(start + partial)).toEqual({ kind: 'layout', creates: [box, box, box] })
  }
  expect(script('await tools.create_frame({width:200});await ' + partial)).toMatchObject({
    creates: [{ width: 200 }, box],
  })
  expect(script('await Promise.all([tools.create_frame({width:200}),' + partial)).toMatchObject({
    creates: [{ width: 200 }, box],
  })
})

it('does not expand runtime lists, conditional calls, comments or code in a string', () => {
  const make = 'tools.create_frame({width:120,height:200})'
  for (const body of [
    'for(const name of load("data")) await ' + make,
    'if(flag) await ' + make,
    'for(const name of ["a","b"]) { if(skip) continue; await ' + make + ' }',
    'const render = () => ' + make,
    'const instructions = "' + make + '"',
    '// ' + make,
  ])
    expect(script(body) ?? {}).not.toHaveProperty('creates')
})

it('bounds large plans and preserves the order of writes within each iteration', () => {
  const scriptBody = 'await tools.create_frame({width:100}); await tools.create_frame({width:200})'
  expect(script('for(const name of ["a","b"]){' + scriptBody + '}')).toMatchObject({
    creates: [{ width: 100 }, { width: 200 }, { width: 100 }, { width: 200 }],
  })
  expect(script('for(const name of ["a","b"]){' + scriptBody + '; break}')).toBeUndefined()
  expect(script('for(let i=0;i<1000000000;i++) await tools.create_frame(config)')).toMatchObject({
    creates: Array.from({ length: 32 }, () => ({})),
  })
})
