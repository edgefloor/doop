import { describe, expect, it } from 'vitest'
import { findBrowserPath, openIsolatedPage } from '../server/screenshot.ts'
import { readWebsitePreview } from '../server/websitePreview.ts'

describe.skipIf(!findBrowserPath())('website source photography', () => {
  it('uses the loaded CDN and selected picture source without exposing signed links or visiting candidates', async () => {
    const { page, close } = await openIsolatedPage()
    try {
      await page.setJavaScriptEnabled(false)
      await page.setRequestInterception(true)
      const loaded: string[] = []
      page.on('request', async (request) => {
        loaded.push(request.url())
        await request.respond({
          status: 200,
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"></svg>',
        })
      })
      await page.setContent(`<!doctype html><base href="https://shop.example/">
        <a href="/detail"><picture>
          <source media="(max-width: 1px)" srcset="https://cdn.example/other.jpg 1x">
          <source srcset="https://cdn.example/a.jpg?w=600 1x, https://cdn.example/a.jpg?w=1200 2x">
          <img src="/fallback.jpg" alt="Apricot">
        </picture></a>
        <img src="/jar.webp?width=320&amp;format=auto" data-large_image="https://unrelated.example/banner.jpg">
        <img src="https://cdn.example/secret.jpg?w=240&amp;signature=x">
        <img src="/x.jpg?width=320&amp;width=secret">
        <img src="/bad.jpg?auto=secret">
        <img src="/thumb.jpg" srcset="/full.jpg?auto=format,compress 2x">
        <img src="/safe.jpg" srcset="/safe.jpg 1000w, /big.jpg?token=secret 2000w" sizes="400px">`)
      const { images } = await page.evaluate(readWebsitePreview, 'https://shop.example/')
      expect(images.map((image) => image.src)).toEqual([
        'https://cdn.example/a.jpg?w=600',
        'https://shop.example/jar.webp?width=320&format=auto',
        'https://shop.example/thumb.jpg',
        'https://shop.example/safe.jpg',
      ])
      expect(images[0]).toMatchObject({
        original: 'https://cdn.example/a.jpg?w=1200',
        page: 'https://shop.example/detail',
      })
      expect(images[2]?.original).toBe('https://shop.example/full.jpg?auto=format,compress')
      expect(JSON.stringify(images)).not.toMatch(/secret|other.jpg|unrelated|signature/)
      expect(loaded.join(' ')).not.toMatch(/1200|detail|big.jpg|other.jpg/)
    } finally {
      await close()
    }
  })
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
