import { describe, expect, it } from 'vitest'
import { searchFrameText } from '../server/frameTextSearch.ts'

describe('searchFrameText', () => {
  it('decodes entities and normalizes whitespace across inline markup without splitting words', () => {
    const html = `<p data-tondo-id="abc123">
      Pi<strong>ck</strong>&nbsp;  <em>a</em><br>Pl&#97;n
      <span> &amp; </span> save&#33;
    </p>`
    expect(searchFrameText(html, 'PICK\t a  plan\n& save!')).toEqual({
      matches: [{ snippet: 'Pick a Plan & save!', elementId: 'abc123' }],
      truncated: false,
    })
  })

  it('uses the nearest valid stamp containing the whole hit, including across sibling elements', () => {
    const html = `<div data-tondo-id="parent">
      <span data-tondo-id="child1">İ<strong>Blue</strong></span>
      <em data-tondo-id="child2">sky</em>
    </div>`
    expect(searchFrameText(html, 'blue').matches).toEqual([{ snippet: 'İBlue sky', elementId: 'child1' }])
    expect(searchFrameText(html, 'sky').matches).toEqual([{ snippet: 'İBlue sky', elementId: 'child2' }])
    expect(searchFrameText(html, 'blue sky').matches).toEqual([{ snippet: 'İBlue sky', elementId: 'parent' }])
    expect(searchFrameText('<p id="abc123" data-tondo-id="&lt;bad&gt;">Sky</p>', 'sky').matches).toStrictEqual([
      { snippet: 'Sky' },
    ])
  })

  it('excludes source, metadata, fallback content and hidden subtrees from matches and context', () => {
    const html = `<!doctype html><html><head><title>Secret</title></head><body>
      <p class="secret" title="> secret" onclick="secret()">Public<!-- secret -->
        <script>throw new Error('secret')</script><style>.secret { color: red }</style>
        <noscript>secret</noscript><template><b>secret</b></template>
        <iframe srcdoc="secret">secret</iframe><textarea>secret</textarea>
        <span hidden>secret</span><span data-tondo-hidden="true">secret</span> copy</p>
      <svg><title>secret</title><desc>secret</desc><defs><text>secret</text></defs><text>Label</text></svg>
    </body></html>`
    expect(searchFrameText(html, 'secret')).toEqual({ matches: [], truncated: false })
    expect(searchFrameText(html, 'public').matches).toEqual([{ snippet: 'Public copy' }])
    expect(searchFrameText(html, 'label').matches).toEqual([{ snippet: 'Label' }])
  })

  it('keeps blocks separate on both entry and exit, including with omitted closing tags', () => {
    const html = 'One<div>Two</div>Three<p>Four<p>Five'
    for (const phrase of ['one two', 'two three', 'four five', 'OneTwo', 'TwoThree']) {
      expect(searchFrameText(html, phrase).matches).toEqual([])
    }
    expect(searchFrameText(html, 'two').matches).toEqual([{ snippet: 'Two' }])
  })

  it('treats even adversarial patterns as literal text and leaves malformed script contents inert', () => {
    const query = String.raw`(a+)+$.*?[x]^{2}|\w`
    const html = `<p>${'a'.repeat(10_000)}!</p><p>${query}</p><script><p>${query}</p>`
    expect(searchFrameText(html, query)).toEqual({ matches: [{ snippet: query }], truncated: false })
    expect(searchFrameText(html, ' \t ')).toEqual({ matches: [], truncated: false })
  })

  it('reports the fourth occurrence, even within a block, without truncating exactly three', () => {
    const html = '<p>One hit</p><p>Hit two</p><p>Third HIT</p>'
    const matches = [{ snippet: 'One hit' }, { snippet: 'Hit two' }, { snippet: 'Third HIT' }]
    expect(searchFrameText(html, 'hit')).toEqual({ matches, truncated: false })
    expect(searchFrameText(html + '<p>Fourth hit</p>', 'hit')).toEqual({ matches, truncated: true })
    const repeated = searchFrameText('hit '.repeat(10_000), 'hit')
    expect(repeated.matches).toHaveLength(3)
    expect(repeated.truncated).toBe(true)
  })

  it('keeps the longest query intact and cuts context without splitting surrogate pairs', () => {
    const query = 'É'.repeat(120)
    const side = '🪐'.repeat(300)
    const result = searchFrameText(side + query + side, query.toLowerCase())
    expect(result).toEqual({
      matches: [{ snippet: '…' + '🪐'.repeat(19) + query + '🪐'.repeat(19) + '…' }],
      truncated: false,
    })
  })

  it('walks deeply nested untrusted markup without recursion', () => {
    const html = '<div data-tondo-id="abc123">' + '<span>'.repeat(12_000) + 'Deep'
    expect(searchFrameText(html, 'deep')).toEqual({
      matches: [{ snippet: 'Deep', elementId: 'abc123' }],
      truncated: false,
    })
  })
})
