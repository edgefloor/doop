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

it('sees reservations even when the caller stores, destructures or returns the IDs', () => {
  const box = { width: 402, height: 874 }
  const action = 'tools.create_frame({...config,width:402,height:874,html:""})'
  const start = 'const list=["one","two","three"]; const ids=[];'
  for (const body of [
    'for (const [i,name] of list.entries()) ids.push((await ' + action + ').id)',
    'for (const name of list) { ids[name] = await ' + action + ' }',
    'for (const [name,n] of [["a",0],["b",1],["c",2]]) { store(name,(await ' + action + ').id) }',
    'store("ids",await Promise.all(list.map(async (name,i)=>(await ' + action + ').id)))',
    'text(await Promise.all(list.map(async name=>{return {id:(await ' + action + ').id}})))',
    'const created = [await ' + action + ', await ' + action + ', await ' + action + ']',
    'const results = await Promise.all([' + action + ',' + action + ',' + action + '].map(p=>p))',
  ])
    expect(script(start + body), body).toMatchObject({ creates: [box, box, box] })
  expect(
    script(
      start +
        'for (const [i,name] of list.entries()) { ids.push((await tools.create_frame({width:402,height:874,html:"',
    ),
  ).toMatchObject({ creates: [box, box, box] })
})

it('does not count calls hidden by destructuring, lazy callbacks or conditional execution', () => {
  const create = 'tools.create_frame({width:42})'
  for (const body of [
    'const {client:tools}=other; await ' + create,
    'for (const [i,tools] of ["one","two"].entries()) await ' + create,
    '["a","b"].map(({tools})=>' + create + ')',
    'ids.push(flag && await ' + create + ')',
    'ids.push(async () => await ' + create + ')',
    'store("id",flag ? await ' + create + ' : null)',
    'for(const [i,name] of load("names").entries()) ids.push(await ' + create + ')',
  ])
    expect(script(body) ?? {}, body).not.toHaveProperty('creates')
})

it('resolves shared literal options with per-screen overrides, without guessing mutable spreads', () => {
  const config = 'const config={width:402,height:874,y:0,html:"",pageId:"p"};'
  const make = (x: number) => 'await tools.create_frame({...config,x:' + x + ',name:"Title"})'
  const boxes = [0, 462, 924].map((x) => ({ x, y: 0, width: 402, height: 874, pageId: 'p' }))
  expect(script(config + [0, 462, 924].map(make).join(';'))).toEqual({ kind: 'creating', creates: boxes })
  expect(script(config + make(0) + ';await tools.create_frame({...config,x:46')).toMatchObject({
    creates: [boxes[0], { unresolved: true }],
  })
  for (const other of ['config.x=23;', 'mutate(config);', 'const alias=config;', 'Object.assign(config, unknown);'])
    expect(script(config + other + make(0))).toMatchObject({ creates: [{ unresolved: true }] })
  for (const dynamic of ['...runtime', 'get width(){return 402}', 'pageId:load("page")', '[key]:0'])
    expect(script('const config={height:874,y:0,' + dynamic + '};' + make(0))).toMatchObject({
      creates: [{ unresolved: true }],
    })
})
