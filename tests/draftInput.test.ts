import { expect, it } from 'vitest'
import { inspectDraft } from '../server/resident/draftInput.ts'
import { draftImage } from '../server/resident/draftImage.ts'

const script = (source: string) => inspectDraft('code_mode', source)

it('recognizes work in unfinished helpers without targeting frames or evaluating code', () => {
  expect(script('const sheet = `.card { color: red')).toEqual({ kind: 'styles' })
  expect(script('store("jar", `<svg viewBox="0 0 12 12"><path d="M')).toEqual({ kind: 'illustration' })
  expect(script('const html = `<main>Hi ${name}</main>`')).toEqual({ kind: 'layout' })
  expect(script('// await tools.set_frame_html({frame_id:"a",html:"<p>private</p>"})')).toBeUndefined()
  expect(inspectDraft('workspace_exec', '<main>private')).toBeUndefined()
})

it('only previews static content that can be tied to a literal write destination', () => {
  expect(
    script('const frame_id = "a"; const result = await tools.set_frame_html({frame_id, html:`<div>Hi</div>'),
  ).toMatchObject({ frameId: 'a', html: '<div>Hi</div>' })
  const prefix = 'await tools.set_frame_html({frame_id:"a",html:'
  expect(script(prefix + '`<main>Gabi</main><section>')).toMatchObject({
    frameId: 'a',
    html: '<main>Gabi</main><section>',
  })
  expect(script(prefix + '`<main>Gabi</main>${load("private")}`})')).toMatchObject({
    frameId: 'a',
    html: '<main>Gabi</main>',
  })
  expect(inspectDraft('set_frame_html', '{"frame_id":"a","html":"<main class=\\"card\\">árvíz</main>')).toMatchObject({
    frameId: 'a',
    html: '<main class="card">árvíz</main>',
  })
  expect(
    script("await tools.append_frame_html({frame_id:'a',start:true,html_chunk:'<header>Hi</header>"),
  ).toMatchObject({ frameId: 'a', html: '<header>Hi</header>' })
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
  expect(script('await tools.edit_frame_html({frame_id:"a",new_str:"<p>edit</p>')).toMatchObject({
    frameId: 'a',
    html: undefined,
  })
})

it('reconstructs bounded static images, omitting scripts, requests and private attributes', () => {
  const svg = draftImage(
    `<style>/*private*/body{background:url(https://private)}</style>
    <script>private()</script><meta http-equiv="refresh" content="0;url=https://private">
    <main data-token="private" onclick="private()">Fish &amp; Chips
    <iframe src="https://private"></iframe><svg><path d="M0 0" onload="private()"/></svg>
    <!--private--></main><p title="private`,
    1080,
    1350,
  )
  expect(svg).toContain('Fish &amp; Chips')
  expect(svg).toContain('d="M0 0"')
  expect(svg).not.toMatch(/private|script|onclick|iframe|onload/)
  expect(draftImage('<style>body{color:red}</style>', 400, 800)).toBeUndefined()
  expect(draftImage('<p>Too large</p>', 10000, 30000)).toBeUndefined()
})

it('composes known string fragments while leaving runtime values and following tools untouched', () => {
  const prefix =
    'const css = "main{color:red}"; const top = `<style>${css}</style>`; const title = "<header>Garden</header>"; await tools.set_frame_html({frame_id:"a",html:'
  const html = '<style>main{color:red}</style><header>Garden</header>'
  expect(script(prefix + '`${top}${title}<main>One</main>')).toMatchObject({
    frameId: 'a',
    html: html + '<main>One</main>',
  })
  expect(
    script(prefix + 'top + title + render() + "unreachable"})\nawait tools.screenshot_frame({frame_id:"b"})'),
  ).toMatchObject({ frameId: 'a', html })
  expect(script(prefix + '`${top}${title}${load("private")}tail`})')).toMatchObject({ frameId: 'a', html })
  expect(script('const loop = loop + "x";await tools.set_frame_html({frame_id:"a",html:loop})')).toMatchObject({
    frameId: 'a',
    html: undefined,
  })
})
