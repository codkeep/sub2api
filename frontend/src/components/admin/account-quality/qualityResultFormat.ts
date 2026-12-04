import type { QualityResultFormat } from '@/api/admin/accountQuality'

export function draftFormat(format?: QualityResultFormat): Required<QualityResultFormat> {
  return {
    display: format?.display || 'auto',
    fallback: format?.fallback || '',
    rules: format?.rules?.map(rule => ({ ...rule, keywords: [...rule.keywords] })) || [],
  }
}

export function formatPayload(format: Required<QualityResultFormat>): QualityResultFormat {
  return {
    ...format,
    rules: format.rules.map(rule => ({
      ...rule,
      label: rule.label.trim(),
      keywords: rule.keywords.map(word => word.trim()).filter(Boolean),
    })),
  }
}
