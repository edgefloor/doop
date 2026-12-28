import type { DesignTokenInput, TokenType } from './designTokens.ts'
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
export type BrandDecisions = Record<string, 'keep' | 'replace'>
export type BrandTokenChange = {
  name: string
  current?: DesignTokenInput
  incoming?: DesignTokenInput
  /** A local difference that can be resolved on this linked version change. */
  local: boolean
}
export type BrandEffect =
  | { kind: 'link' | 'detach' }
  | { kind: 'guide'; logos: number; assets: number }
  | { kind: 'addComponent' | 'updateComponent' | 'keepComponent'; name: string }

export type BrandConflict =
  | { kind: 'guideConflict' | 'themeLimit' | 'tokenLimit' }
  | { kind: 'tokenConflict' | 'componentConflict' | 'aliasConflict'; name: string }

export type BrandReview = {
  /** Stable across decisions, different if the canvas or application changed. */
  basis: string
  previous?: ResourceVersion
  reviewToken: string
  changes: string[]
  conflicts: string[]
  tokenChanges: BrandTokenChange[]
  otherChanges: BrandEffect[]
  otherConflicts: BrandConflict[]
}
export type BrandLink = { kit: ResourceVersion; latest: number }
