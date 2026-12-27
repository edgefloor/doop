import { teams } from './teams'
import type { Catalog } from '..'
import { lesson } from './lesson'
import { common } from './common'
import { settings } from './settings'
import { shell } from './shell'
import { brands } from './brands'
import { home } from './home'
import { rail } from './rail'
import { connect } from './connect'
import { connections } from './connections'
import { auth } from './auth'
import { account } from './account'
import { agentKeys } from './agentKeys'
import { webhooks } from './webhooks'
import { fonts } from './fonts'
import { agents } from './agents'
import { skills } from './skills'
import { models } from './models'
import { canvas } from './canvas'
import { stage } from './stage'
import { inspector } from './inspector'
import { panels } from './panels'
import { automations } from './automations'
import { workspace } from './workspace'
import { community } from './community'
import { templates } from './templates'
import { admin } from './admin'
import { ui } from './ui'
import { components } from './components'
import { onboarding } from './onboarding'
import { actions } from './actions'
import { plans } from './plans'
import { folders } from './folders'
import { ru as extra } from '../../../integrations/optionalMessages'

const defaults = {
  exportTitle: 'Экспорт из Tondo',
  exportPdfSource: 'Документ PDF',
  exportPdfSourceBlurb: 'По одной векторной странице на фрейм. Текст можно выделять.',
  exportLede: 'Выберите тип документа, а затем фреймы для экспорта.',
  exportWait: 'Повторный экспорт {label} через {seconds} с…',
  exportSaved: 'Сохранено файлов {label}: {saved}/{total}',
  frameExportLede: panels.frameExportLede,
  planImport: plans.rowImportWeb,
  planExport: plans.rowExportFiles,
  planRowImportTools: '',
  planRowExportTools: '',
}

export const ru: Catalog = {
  lesson,
  common,
  settings,
  shell,
  brands,
  home,
  rail,
  connect,
  connections,
  auth,
  account,
  agentKeys,
  webhooks,
  fonts,
  agents,
  skills,
  models,
  canvas,
  stage,
  inspector,
  panels,
  automations,
  workspace,
  teams,
  community,
  templates,
  admin,
  ui,
  components,
  tools: { ...defaults, ...extra },
  onboarding,
  actions,
  plans,
  folders,
}
