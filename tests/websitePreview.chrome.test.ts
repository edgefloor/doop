import { describe, expect, it } from 'vitest'
import { findBrowserPath, openIsolatedPage } from '../server/screenshot.ts'
import { readWebsitePreview } from '../server/websitePreview.ts'

describe.skipIf(!findBrowserPath())('website source photography', () => {
  it('connects thumbnails to product pages and originals in a bounded passive read', async () => {
    const { page, close } = await openIsolatedPage()
    try {
      await page.setJavaScriptEnabled(false)
      await page.setOfflineMode(true)
      await page.setContent(`<!doctype html><base href="https://shop.example/shop/">
        <a href="../product"><img src="jar.jpg" alt="Kápia" width="300" height="300"></a>
        <img src="jar.jpg" width="300" height="300">
        <a href="/original.jpg"><img src="/detail.jpg" width="600" height="800"></a>
        <img src="/small.png" data-large_image="/full.png" width="200" height="200">
        <img src="/pixel.gif" width="1" height="1">
        <img src="/hidden.png" hidden width="300" height="300">
        <img src="https://other.example/ad.jpg" width="300" height="300">
        <img src="/private.jpg?token=secret" width="300" height="300">
        <img src="https://user:pass@shop.example/private.jpg" width="300" height="300">
        <a href="/?add-to-cart=123"><img src="/safe.jpg" width="200" height="200" data-large_image="https://other.example/private.jpg"></a>
        ${Array.from({ length: 30 }, (_, i) => `<img src="${i}.jpg" width="140" height="140" alt="${'x'.repeat(500)}">`).join('')}`)
      const { images } = await page.evaluate(readWebsitePreview, 'https://shop.example/')
      expect(images).toHaveLength(12)
      expect(images[0]).toEqual({
        src: 'https://shop.example/shop/jar.jpg',
        alt: 'Kápia',
        width: 300,
        height: 300,
        page: 'https://shop.example/product',
      })
      expect(images[1]?.original).toBe('https://shop.example/original.jpg')
      expect(images[2]?.original).toBe('https://shop.example/full.png')
      expect(images[3]).toEqual({ src: 'https://shop.example/safe.jpg', alt: '', width: 200, height: 200 })
      expect(images[4]?.alt).toHaveLength(100)
      expect(JSON.stringify(images)).not.toMatch(/secret|other.example|private|hidden|pixel|cart/)
    } finally {
      await close()
    }
  })
})
