import type { BrandCatalog } from '../catalog.ts'
import { apply, applyReviewed, review } from './application.ts'
import { link, read, save, versions } from './catalog.ts'
import { extract } from './extract.ts'

const catalog = { versions, apply } satisfies BrandCatalog
export const brandService = { ...catalog, read, save, extract, review, applyReviewed, link }
