import type { BrandApplication, ResourceChoice, ResourceVersion } from '../../shared/tondoResources.ts'

/** Resolved from a signed-in session and a validated destination workspace.
 * A null workspace represents a personal canvas on an independent installation.
 * The provider rechecks access to every source version and destination. */
export type CatalogMember = { userId: string; workspaceId: string | null }

export interface BrandCatalog {
  versions(member: CatalogMember): Promise<ResourceChoice[]>
  apply(member: CatalogMember, canvasId: string, application: BrandApplication): Promise<void>
}

export interface TemplateCatalog {
  versions(member: CatalogMember): Promise<ResourceChoice[]>
  /** The key is scoped to the member and workspace. Retry returns the same
   * private copy. If supplied, brand overrides the template's default kit. */
  instantiate(
    member: CatalogMember,
    input: { template: ResourceVersion; name: string; requestId: string; brand?: BrandApplication },
  ): Promise<{ canvasId: string }>
}

/** Built once per Express app. Unavailable providers must never silently
 * substitute blank designs for pinned versions. */
export interface ResourceCatalog {
  brands?: BrandCatalog
  templates?: TemplateCatalog
}
