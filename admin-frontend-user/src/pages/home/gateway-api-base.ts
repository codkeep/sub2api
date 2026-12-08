import { safeWebUrl } from '@/components/layout/portal'
import { buildGatewayUrl } from '@/services/request'

export function gatewayApiBase(configured?: string) {
  const source = safeWebUrl(configured, true) ?? safeWebUrl(buildGatewayUrl('/v1'), true) ?? '/v1'
  const url = new URL(source, window.location.origin)
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/i, '')
  return `${url.origin}${path}/v1`
}
