import type {
  BrandContent,
  BrandDecisions,
  BrandLink,
  BrandReview,
  BrandSave,
  BrandSnapshot,
} from '../../shared/brands'
import {
  resourceChoices,
  type BrandApplication,
  type ResourceChoices,
  type ResourceVersion,
} from '../../shared/tondoResources'
import { req } from './api'

export function brandsPath(workspaceId?: string, action?: 'extract' | 'apply', canvasId?: string) {
  const query = new URLSearchParams()
  if (workspaceId) query.set('workspaceId', workspaceId)
  if (action && canvasId) query.set(action, canvasId)
  return query.size ? '/brands?' + query : '/brands'
}

function scopedUrl(path: string) {
  const workspace = new URLSearchParams(location.search).get('workspaceId')
  return path + (workspace ? '?workspaceId=' + encodeURIComponent(workspace) : '')
}

function request<T>(path: string, input?: unknown) {
  return req<T>(scopedUrl(path), input === undefined ? undefined : { method: 'POST', body: JSON.stringify(input) })
}
const base = '/api/tondo/brands/'
export const brandApi = {
  list: async () => (await request<ResourceChoices>(resourceChoices.brands)).items,
  read: (kit: ResourceVersion) => request<BrandSnapshot>(base + 'read', { kit }),
  save: (input: BrandSave) => request<BrandSnapshot>(base + 'save', input),
  permissions: () => request<{ organization: boolean; platform: boolean }>(base + 'permissions'),
  canvases: () => request<{ id: string; name: string }[]>(base + 'canvases'),
  assetUrl: (kit: ResourceVersion, assetId: string) =>
    scopedUrl(base + kit.id + '/' + kit.version + '/assets/' + encodeURIComponent(assetId)),
  upload: (file: File) =>
    req<{ id: string; name: string; url: string }>(scopedUrl(base + 'uploads'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      body: file,
    }),
  assets: () => request<{ id: string; name: string; url: string }[]>(base + 'assets'),
  library: () =>
    request<{ fonts: string[]; components: { name: string; html: string; library: string }[] }>(base + 'library'),
  extract: (canvasId: string) => request<BrandContent>(base + 'extract', { canvasId }),
  website: (url: string, authorized: boolean) => request<BrandContent>(base + 'website', { url, authorized }),
  link: (canvasId: string) => request<BrandLink | null>(base + 'link', { canvasId }),
  review: (canvasId: string, application: BrandApplication, decisions?: BrandDecisions) =>
    request<BrandReview>(base + 'review', { canvasId, application, decisions }),
  apply: async (canvasId: string, application: BrandApplication, reviewToken: string, decisions?: BrandDecisions) => {
    await request(base + 'apply', { canvasId, application, reviewToken, decisions })
  },
  create: (name: string, application: BrandApplication) =>
    request<{ canvasId: string }>(base + 'create', { name, application }),
}
