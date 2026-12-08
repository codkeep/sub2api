import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronDown } from 'lucide-react'
import { usePortalPreferences } from '@/components/layout/portal'
import { cn } from '@/lib/utils'
import { PageState } from './PageState'

export type Column<T> = {
  label: ReactNode
  /** Override the table heading while keeping the field label on mobile cards. */
  desktopLabel?: ReactNode
  id?: string
  render: (row: T) => ReactNode
  align?: 'right'
  noWrap?: boolean
  sort?: 'ascending' | 'descending'
  onSort?: () => void
  mobileTitle?: boolean
  showOnMobile?: (row: T) => boolean
}

type TableProps<T> = {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string | number
  empty?: string
  headerOnEmpty?: boolean
  className?: string
  label?: string
  /** Pin both edges, or keep only the row actions reachable during horizontal scroll. */
  pinEdges?: boolean | 'end'
  isRowSelected?: (row: T) => boolean
  /** Summary tables inside charts stay compact even on narrow screens. */
  layout?: 'responsive' | 'compact'
}

// Match the legacy DataTable breakpoint. Only mount one representation of each row.
const desktop = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 768px)') : undefined
const isDesktop = () => desktop?.matches ?? true
const subscribe = (listener: () => void) => {
  desktop?.addEventListener('change', listener)
  return () => desktop?.removeEventListener('change', listener)
}

function columnKey<T>(column: Column<T>, index: number) {
  return column.id ?? (typeof column.label === 'string' ? column.label : index)
}

function SortButton<T>({ column, mobile }: { column: Column<T>; mobile?: boolean }) {
  const { text } = usePortalPreferences()
  const Icon = column.sort === 'ascending' ? ArrowUp : column.sort === 'descending' ? ArrowDown : ArrowDownUp
  return <button type="button" className="portal-table-sort" data-active={Boolean(column.sort)} onClick={column.onSort}>
    {mobile ? column.label : column.desktopLabel ?? column.label}<Icon className="size-3.5 shrink-0" aria-hidden="true" />
    {mobile && column.sort && <span className="sr-only">{column.sort === 'ascending' ? text('table.sortedAscending') : text('table.sortedDescending')}</span>}
  </button>
}

export function Table<T>({ columns, rows, rowKey, empty, headerOnEmpty, className, label, pinEdges, isRowSelected, layout = 'responsive' }: TableProps<T>) {
  const desktopView = useSyncExternalStore(subscribe, isDesktop, () => true)
  const { text } = usePortalPreferences()
  const scrollRegion = useRef<HTMLDivElement>(null)
  const showTable = (rows.length > 0 || headerOnEmpty) && (desktopView || layout === 'compact')

  useEffect(() => {
    const region = scrollRegion.current
    if (!showTable || !pinEdges || !region) return
    const updateEdges = () => {
      const offset = Math.abs(region.scrollLeft)
      region.toggleAttribute('data-hidden-start', pinEdges === true && offset > 1)
      region.toggleAttribute('data-hidden-end', region.scrollWidth - region.clientWidth - offset > 1)
    }
    const observer = new ResizeObserver(updateEdges)
    observer.observe(region)
    if (region.firstElementChild) observer.observe(region.firstElementChild)
    region.addEventListener('scroll', updateEdges, { passive: true })
    updateEdges()
    return () => {
      region.removeEventListener('scroll', updateEdges)
      observer.disconnect()
      region.removeAttribute('data-hidden-start')
      region.removeAttribute('data-hidden-end')
    }
  }, [pinEdges, showTable])

  if (!rows.length && !showTable) return <PageState empty={empty} />
  const name = label ?? text('table.dataRecords')
  const selection = columns.find((column) => column.id === 'select')
  const actions = columns.find((column) => column.id === 'actions')

  if (!desktopView && layout === 'responsive') {
    const title = columns.find((column) => column.mobileTitle)
    const fields = columns.filter((column) => column !== title && column !== selection && column !== actions)
    const sorters = columns.filter((column) => column.onSort)
    return <div className="min-w-0 space-y-3">
      {(selection || sorters.length > 0) && <div className="flex flex-wrap items-start justify-between gap-2">
        {selection && <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-card px-3 py-2 text-xs font-medium text-muted-foreground">
          {selection.label}{text('table.selectThisPage')}
        </label>}
        {sorters.length > 0 && <details className="portal-table-mobile-sort">
          <summary><ArrowDownUp className="size-3.5" aria-hidden="true" />{text('table.sort')}<ChevronDown className="size-3.5" aria-hidden="true" /></summary>
          <div className="flex flex-wrap gap-1.5 p-2">{sorters.map((column, index) => <SortButton key={columnKey(column, index)} column={column} mobile />)}</div>
        </details>}
      </div>}
      <ul role="list" aria-label={name} className="grid min-w-0 gap-3">
        {rows.map((row) => <li key={rowKey(row)} className="portal-list-card" data-selected={isRowSelected?.(row) || undefined}>
          {(title || selection) && <div className="portal-list-card-header">
            {title && <div className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]"><span className="sr-only">{title.label}: </span>{title.render(row)}</div>}
            {selection && <div className="ml-auto flex shrink-0 items-center">{selection.render(row)}</div>}
          </div>}
          {fields.length > 0 && <dl className="portal-list-card-body portal-table-fields">
            {fields.map((column, index) => column.showOnMobile?.(row) === false ? null : <div key={columnKey(column, index)}>
              <dt>{column.label}</dt><dd className={cn(column.align === 'right' && 'tabular-nums')}>{column.render(row)}</dd>
            </div>)}
          </dl>}
          {actions && actions.showOnMobile?.(row) !== false && <div className="portal-list-card-footer flex flex-wrap items-center justify-end gap-2">{actions.render(row)}</div>}
        </li>)}
      </ul>
    </div>
  }

  const firstDataColumn = columns.find((column) => column !== selection && column !== actions)
  const pin = (column: Column<T>) => {
    if (!pinEdges) return undefined
    if (column === actions) return 'end'
    if (pinEdges === 'end') return undefined
    if (column === selection) return 'selection'
    return column === firstDataColumn ? (selection ? 'after-selection' : 'start') : undefined
  }
  // Follow the legacy table's padding tiers as columns are shown or hidden.
  const density = columns.length >= 10 ? 'dense' : columns.length >= 7 ? 'regular' : columns.length >= 5 ? 'relaxed' : 'sparse'
  return <div ref={scrollRegion} className={cn('portal-table-scroll', layout === 'compact' && 'portal-table-compact', className)} data-pin-edges={pinEdges || undefined} tabIndex={0} role="region" aria-label={name}>
    <table className="portal-data-table" data-density={density}>
      <thead><tr>{columns.map((column, index) => <th
        key={columnKey(column, index)} scope="col" aria-sort={column.sort} data-column={column.id} data-pin={pin(column)}
        className={cn(column.align === 'right' && 'text-right')}
      >{column.onSort ? <SortButton column={column} /> : column.desktopLabel ?? column.label}</th>)}</tr></thead>
      <tbody>{rows.length === 0 ? <tr><td colSpan={columns.length}><PageState empty={empty} /></td></tr> : rows.map((row) => <tr key={rowKey(row)} data-selected={isRowSelected?.(row) || undefined}>{columns.map((column, index) => <td
        key={columnKey(column, index)} data-column={column.id} data-pin={pin(column)} data-nowrap={column.noWrap || column.align === 'right' || undefined} className={cn(column.align === 'right' && 'text-right tabular-nums')}
      >{column.render(row)}</td>)}</tr>)}</tbody>
    </table>
  </div>
}
