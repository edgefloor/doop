import { useLocale, useT, type Locale } from '@/lib/i18n'
import { en, type LearnLabels } from './en'
import { ptBR } from './pt-BR'
import { zhCN } from './zh-CN'
import { ru } from './ru'

const catalogs = { en, 'pt-BR': ptBR, 'zh-CN': zhCN, ru } satisfies Record<Locale, LearnLabels>

export function useLearn() {
  const { locale } = useLocale()
  const t = useT()
  return {
    ...catalogs[locale],
    learn: t('lesson.learn'),
    clients: t('lesson.client'),
    expectedElements: t('lesson.expected'),
  }
}
