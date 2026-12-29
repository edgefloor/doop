import type { BrandApplication, ResourceChoice, ResourceVersion, ResourceVisibility } from './tondoResources.ts'

type Selection = { pageIds: string[]; frameIds: string[] }

export type TemplatePublish = {
  canvasId: string
  /** Only a fully selected inventory reviewed by the publisher includes unused components. */
  selection?: Selection & { wholeCanvas?: true }
  /** Present only when publishing a new version of an existing template. */
  id?: string
  name: string
  visibility: ResourceVisibility
  description: string
  category: string
  tags: string[]
  cover: string | null
  brand?: BrandApplication
  lesson?: ResourceVersion
}

/** Catalog metadata is safe to show to consumers. Never include a source canvas or asset URL. */
export type TemplateSummary = ResourceChoice &
  Omit<TemplatePublish, 'selection' | 'id' | 'canvasId' | 'name' | 'visibility'> & {
    frames: string[]
    pages: string[]
    canPublish: boolean
  }

export type TemplateSource = {
  pages: { id: string; name: string }[]
  frames: {
    id: string
    pageId: string
    name: string
    width: number
    height: number
    hidden?: boolean
    locked?: boolean
  }[]
}

/** Only identifiers from the published version can be used to select a copy. */
export type TemplatePreview = TemplateSource & { canCopy: boolean }

export type TemplateInstance = {
  template: ResourceVersion
  selection?: Selection
  name: string
  requestId: string
  brand?: BrandApplication
}
