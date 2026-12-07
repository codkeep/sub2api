export type QueryFilterValue = string | number | boolean | null | undefined
export type QueryFilters = Readonly<Record<string, QueryFilterValue>>
export type QueryPart = string | number | boolean | null | QueryFilters

export interface UserQueryContext {
  epoch: number
  userId: number | null
  locale: string
  timezone: string
}

export const publicScope = ['public'] as const
export const privateScope = ['private'] as const

export const queryKeys = {
  public: (locale: string, timezone: string, domain: string, ...parts: QueryPart[]) => [...publicScope, locale, timezone, domain, ...parts] as const,
  private: (context: UserQueryContext, domain: string, ...parts: QueryPart[]) => [...privateScope, context.epoch, context.userId, context.locale, context.timezone, domain, ...parts] as const,
  session: (epoch: number, userId?: number) => userId === undefined ? [...privateScope, epoch] as const : [...privateScope, epoch, userId] as const,
  user: (context: UserQueryContext) => queryKeys.private(context, 'current-user'),
  publicSettings: (locale: string, timezone: string) => queryKeys.public(locale, timezone, 'public-settings'),
  announcements: (context: UserQueryContext) => queryKeys.private(context, 'announcements'),
  keys: (context: UserQueryContext, filters?: QueryFilters) => filters ? queryKeys.private(context, 'keys', filters) : queryKeys.private(context, 'keys'),
  key: (context: UserQueryContext, id: number) => queryKeys.private(context, 'keys', 'detail', id),
  subscriptions: (context: UserQueryContext, view?: 'all' | 'active' | 'summary' | 'progress') => view ? queryKeys.private(context, 'subscriptions', view) : queryKeys.private(context, 'subscriptions'),
  usage: (context: UserQueryContext, filters: QueryFilters) => queryKeys.private(context, 'usage', 'list', filters),
  orders: (context: UserQueryContext, filters: QueryFilters) => queryKeys.private(context, 'orders', 'list', filters),
  order: (context: UserQueryContext, id: number) => queryKeys.private(context, 'orders', 'detail', id),
  batchImage: (context: UserQueryContext, keyRecordId: number, ...parts: QueryPart[]) => queryKeys.private(context, 'batch-image', keyRecordId, ...parts),
}
