import type { TokenType } from './designTokens.ts'
import type { ResourceChoice, ResourceVersion, ResourceVisibility } from './tondoResources.ts'

export type BrandToken = { name: string; value: string; type?: TokenType }
export type BrandAsset = { name: string; assetId: string }
export type BrandComponent = { name: string; html: string }
export type BrandVariant = { name: string; colors: BrandToken[] }
export type BrandContent = {
  logos: BrandAsset[]
  assets: BrandAsset[]
  colors: BrandToken[]
  typography: BrandToken[]
  spacing: BrandToken[]
  components: BrandComponent[]
  guidelines: string
  variants: BrandVariant[]
}
export type BrandSnapshot = ResourceChoice & { content: BrandContent }
export type BrandSave = {
  name: string
  visibility: ResourceVisibility
  content: BrandContent
  base?: ResourceVersion
}
export type BrandReview = { reviewToken: string; changes: string[]; conflicts: string[] }
export type BrandLink = { kit: ResourceVersion; latest: number }
