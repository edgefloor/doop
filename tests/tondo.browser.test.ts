import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
describe.skipIf(!findBrowserPath())('Tondo hosted entry', { timeout: 30000 }, () => {
  const pages = pagePerTest()
  it('pins Whop and lets a member disconnect and reconnect OIDC from settings', async () => {
    const page = await pages.open()
    await page.goto(fixtureUrl('tondo.html') + '?scenario=settings')
    await page.waitForFunction(() => document.body.innerText.includes('Disconnect'), { timeout: 5000 })
    const actions = await page.evaluate(
      () => Array.from(document.querySelectorAll('button')).filter((b) => b.innerText === 'Disconnect').length,
    )
    expect(actions).toBe(1)
    await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.innerText === 'Disconnect')
        ?.click(),
    )
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('button')).some((b) => b.innerText === 'Connect'),
      { timeout: 5000 },
    )
    await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.innerText === 'Connect')
        ?.click(),
    )
    await page.waitForFunction(() => location.search === '?scenario=login', { timeout: 5000 })
  })
  for (const [scenario, copy] of [
    ['login', 'Continue with Whop'],
    ['mixed', 'Sign in with Pocket ID'],
    ['connect', 'Connect Whop'],
    ['inactive', 'Join or renew'],
    ['outage', 'Whop is unavailable'],
    ['invite', 'Accept seat'],
    ['team', 'Share with organization'],
    ['course', 'Connect Codex'],
  ] as const) {
    it('renders ' + scenario + ' at phone width without exposing the dashboard', async () => {
      const page = await pages.open()
      await page.setViewport({ width: 375, height: 720 })
      await page.goto(fixtureUrl('tondo.html') + '?scenario=' + scenario)
      await page.waitForFunction((text) => document.body.innerText.includes(text), { timeout: 5000 }, copy)
      const text = await page.evaluate(() => document.body.innerText)
      expect(text).toContain('Source code')
      if (scenario === 'mixed' || scenario === 'login') {
        expect(text).toContain('Continue with Whop')
        expect(Boolean(await page.$('input[type=password]'))).toBe(scenario === 'mixed')
      }
      expect(text).not.toContain('Private dashboard')
      if (scenario === 'outage' || scenario === 'invite') expect(text).not.toContain('Join or renew')
      expect(await page.evaluate(() => document.querySelector('.td-shell')!.scrollWidth)).toBeLessThanOrEqual(375)
      if (scenario === 'course') {
        await page.click('button.primary')
        await page.waitForFunction(() => document.body.innerText.includes('Private dashboard'))
      }
    })
  }
})
