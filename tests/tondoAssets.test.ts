import { it, expect } from 'vitest'
import { assetTicket, ticketOwner } from '../server/tondo/assets'
import { mapTondoAssets, stripTondoTickets } from '../shared/tondoAssets'
import { productSeats } from '../server/tondo/config'

it('issues short-lived file-specific tickets, leaving unrelated URLs and source intact', () => {
  const token = assetTicket('a', 'c', 'u', 100)
  expect(ticketOwner(token, 'a', 'c', 101)).toBe('u')
  expect(ticketOwner(token, 'b', 'c', 101)).toBeUndefined()
  expect(ticketOwner(token, 'a', 'd', 101)).toBeUndefined()
  expect(ticketOwner(token, 'a', 'c', 180100)).toBeUndefined()
  const html =
    '<img src="https://tondo.example/a/file.png"><img src="https://example.net/a/other.png"><style>p{background:url(/a/bg.png)}</style>'
  const signed = mapTondoAssets(html, 'https://tondo.example', (_, path) => path + '?td_asset=' + token)
  expect(signed.match(/td_asset/g)).toHaveLength(2)
  expect(signed).toContain('other.png"')
  expect(stripTondoTickets(signed)).toBe(html)
})
it('refuses ambiguous or invalid product mappings', () => {
  expect(() => productSeats('prod_a:1,prod_a:2')).toThrow()
  expect(() => productSeats('prod_a:0')).toThrow()
  expect(() => productSeats('other:1')).toThrow()
})
