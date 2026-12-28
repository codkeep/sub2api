import type { MessageKey, Translate } from '@/i18n'

type ErrorDetails = { code?: unknown; message?: unknown; reason?: unknown }

const errorMessageKeys: Record<string, MessageKey> = {
  REDEEM_CODE_NOT_FOUND: 'errors.redeemCodeNotFound',
  REDEEM_CODE_USED: 'errors.redeemCodeUsed',
  REDEEM_CODE_EXPIRED: 'errors.redeemCodeExpired',
  REDEEM_RATE_LIMITED: 'errors.redeemRateLimited',
  REDEEM_CODE_LOCKED: 'errors.redeemCodeLocked',
  REDEEM_BATCH_USER_LIMIT_REACHED: 'errors.redeemBatchUserLimitReached',
  REDEEM_CODE_UNSUPPORTED_TYPE: 'errors.redeemCodeUnsupportedType',
  REDEEM_CODE_INVALID: 'errors.redeemCodeInvalid',
}

function errorDetails(error: unknown): ErrorDetails {
  return error && typeof error === 'object' ? error as ErrorDetails : {}
}

export function localizedErrorText(error: unknown, text: Translate) {
  const details = errorDetails(error)
  const reason = typeof details.reason === 'string' ? details.reason : typeof details.code === 'string' ? details.code : undefined
  const key = reason ? errorMessageKeys[reason] : undefined
  if (key) return text(key)
  return typeof details.message === 'string' && details.message ? details.message : text('common.requestFailed')
}
