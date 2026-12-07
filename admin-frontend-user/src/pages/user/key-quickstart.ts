export function quickstartKeyId(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

// Carry only the account-scoped record ID. The key itself never enters the URL.
export function quickstartCheckoutPath(keyId: number) {
  return `/purchase/add-funds?${new URLSearchParams({ tab: 'recharge', from: 'quickstart', key_id: String(keyId) })}`
}

export function quickstartSetupPath(keyId?: number) {
  const params = new URLSearchParams({ setup: '1' })
  if (keyId != null) params.set('key_id', String(keyId))
  return `/keys?${params}`
}
