import type { BrandApplication, ResourceChoice, ResourceVersion, ResourceVisibility } from './tondoResources.ts'

export type TemplatePublish = {
  canvasId: string
  selection?: { pageIds: string[]; frameIds: string[] }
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

export type TemplateInstance = {
  template: ResourceVersion
  name: string
  requestId: string
  brand?: BrandApplication
}

export type TemplateSource = {
  pages: { id: string; name: string }[]
  frames: { id: string; pageId: string; name: string }[]
}
