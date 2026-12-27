/** A published version is immutable. A lesson or a linked design pins the
 * version that was selected, never whatever happens to be latest at launch. */
export type ResourceVersion = { id: string; version: number }
export type ResourceVisibility = 'personal' | 'organization' | 'platform'
export type ResourceChoice = ResourceVersion & { name: string; visibility: ResourceVisibility }
export type BrandApplication = { kit: ResourceVersion; mode: 'linked' | 'copy' }

/** Catalog pickers expose published versions available to the current member.
 * Keep these responses free of the source canvas, private URLs and credentials. */
export type ResourceChoices = { items: ResourceChoice[] }
export const resourceChoices = {
  brands: '/api/tondo/brands/versions',
  templates: '/api/tondo/templates/versions',
} as const
