import type { InjectionKey, Ref } from 'vue'

export const dialogPopoversKey: InjectionKey<{
  outlet: Ref<HTMLElement | null>
  active: Readonly<Ref<boolean>>
} | null> = Symbol('dialog-popovers')
