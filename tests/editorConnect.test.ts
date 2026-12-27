import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { editorCallbackURL, editorRedirect, embedTarget, parseEditorConnectQuery } from '../shared/editorConnect.ts'

/* The link rules of the editor extension's sign-in (shared/editorConnect.ts). */

const STATE = '0123456789abcdef0123456789abcdef'

describe('editorRedirect', () => {
  it('accepts the extension ID declared by the VS Code package', () => {
    const { publisher, name } = JSON.parse(readFileSync('vscode-extension/package.json', 'utf8')) as {
      publisher: string
      name: string
    }
    expect(editorRedirect(`vscode://${publisher}.${name}/auth`)?.editor).toBe('VS Code')
  })

  it('takes the deep link of every editor the extension runs in', () => {
    expect(editorRedirect('vscode://edgefloor.tondo/auth')?.editor).toBe('VS Code')
    expect(editorRedirect('cursor://edgefloor.tondo/auth')?.editor).toBe('Cursor')
    expect(editorRedirect('vscode-insiders://Edgefloor.Tondo/auth')?.editor).toBe('VS Code Insiders')
    expect(editorRedirect('vscode://edgefloor.tondo/auth?windowId=2')?.editor).toBe('VS Code')
  })

  it('refuses anything that would hand the code to someone else', () => {
    for (const bad of [
      'https://tondo.example.org/auth',
      'https://evil.test/auth',
      'vscode://other.extension/auth',
      'vscode://edgefloor.tondo/other',
      'vscode://edgefloor.tondo.evil.test/auth',
      'vscode://user@edgefloor.tondo/auth',
      'vscode://edgefloor.tondo:80/auth',
      'javascript:alert(1)',
      'not a url',
      '',
    ])
      expect(editorRedirect(bad), bad).toBeNull()
  })
})

describe('parseEditorConnectQuery', () => {
  it('needs a state and an editor link', () => {
    const redirect = encodeURIComponent('vscode://edgefloor.tondo/auth')
    expect(parseEditorConnectQuery(`?redirect=${redirect}&state=${STATE}`)).toEqual({
      redirect: 'vscode://edgefloor.tondo/auth',
      state: STATE,
    })
    expect(parseEditorConnectQuery(`?redirect=${redirect}`)).toBeNull()
    expect(parseEditorConnectQuery(`?redirect=${redirect}&state=short`)).toBeNull()
    expect(parseEditorConnectQuery(`?redirect=https%3A%2F%2Fevil.test&state=${STATE}`)).toBeNull()
  })
})

describe('editorCallbackURL', () => {
  it('adds the code and state and keeps what the editor put on its link', () => {
    const url = new URL(
      editorCallbackURL({ redirect: 'vscode://edgefloor.tondo/auth?windowId=2', state: STATE }, 'c0de'),
    )
    expect(url.protocol).toBe('vscode:')
    expect(url.pathname).toBe('/auth')
    expect(url.searchParams.get('windowId')).toBe('2')
    expect(url.searchParams.get('code')).toBe('c0de')
    expect(url.searchParams.get('state')).toBe(STATE)
  })

  it('will not build a link for a redirect that is not an editor', () => {
    expect(() => editorCallbackURL({ redirect: 'https://evil.test/auth', state: STATE }, 'c0de')).toThrow()
  })
})

describe('embedTarget', () => {
  it('keeps same-origin paths only', () => {
    expect(embedTarget('/c/abc123')).toBe('/c/abc123')
    expect(embedTarget('/c/abc123?frame=x#y')).toBe('/c/abc123?frame=x#y')
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', 'c/abc', '', undefined, 42])
      expect(embedTarget(bad), String(bad)).toBeNull()
  })
})
