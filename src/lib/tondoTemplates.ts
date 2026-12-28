import { resourceChoices, type ResourceChoices, type ResourceVisibility } from '../../shared/tondoResources'
import type {
  TemplateInstance,
  TemplatePreview,
  TemplatePublish,
  TemplateSource,
  TemplateSummary,
} from '../../shared/tondoTemplates'
import { ApiError, req } from './api'

function scoped(path: string, workspaceId?: string | null) {
  return workspaceId ? `${path}?workspaceId=${encodeURIComponent(workspaceId)}` : path
}

export function templatesPath(workspaceId?: string | null) {
  return scoped('/templates', workspaceId)
}

const root = '/api/tondo/templates'

export function fetchTemplates(workspaceId: string | null) {
  return req<{ items: TemplateSummary[]; scopes: ResourceVisibility[] }>(scoped(root, workspaceId))
}

function submit<T>(path: string, workspaceId: string | null, input: TemplatePublish | TemplateInstance) {
  return req<T>(scoped(path, workspaceId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tondo': '1' },
    body: JSON.stringify(input),
  })
}

export function publishTemplate(workspaceId: string | null, input: TemplatePublish) {
  return submit<TemplateSummary>(root, workspaceId, input)
}

export function previewTemplate(workspaceId: string | null, item: TemplateSummary, signal: AbortSignal) {
  const path = root + '/' + encodeURIComponent(item.id) + '/' + item.version + '/preview'
  return req<TemplatePreview>(scoped(path, workspaceId), { signal })
}

export function instantiateTemplate(workspaceId: string | null, input: TemplateInstance) {
  return submit<{ canvasId: string }>(root + '/instantiate', workspaceId, input)
}

export async function templateBrands(workspaceId: string | null) {
  try {
    return (await req<ResourceChoices>(scoped(resourceChoices.brands, workspaceId))).items
  } catch (error) {
    // The standalone templates installation has no brands route. A production SPA
    // fallback can return index.html with status 200 for an unregistered GET.
    if (error instanceof SyntaxError || (error instanceof ApiError && error.status === 404)) return []
    throw error
  }
}

export function templateSource(canvasId: string, workspaceId: string | null) {
  return req<TemplateSource>(scoped(root + '/source/' + encodeURIComponent(canvasId), workspaceId))
}
