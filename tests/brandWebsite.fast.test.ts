import { expect, it } from 'vitest'
import { websiteProposal } from '../server/tondo/brands/website.ts'

it('proposes editable design values without preserving site HTML, strings or URLs', () => {
  const draft = websiteProposal(`<style>
    :root{ --ink:#abc; --fg:#062134; }
    h1 { font-family: "Work Sans", sans-serif; font-size: 32px; color: #062134; }
    main{padding:16px 8px; gap:8px; background:url(https://example.test/secret/#fff)}
    main::after{content:"#333"}
    </style><main style="color:rgb(8, 24, 126)">Private text</main>`)
  expect(draft.colors.map((x) => x.value)).toEqual(['#062134', 'rgb(8, 24, 126)', '#aabbcc'])
  expect(draft.typography.map((x) => x.value)).toEqual(['Work Sans', '32px'])
  expect(draft.spacing.map((x) => x.value)).toEqual(['8px', '16px'])
  expect(JSON.stringify(draft)).not.toMatch(/secret|example|Private|https/)
  expect(() => websiteProposal('<body>No CSS</body>')).toThrow('No reusable styles')
})
