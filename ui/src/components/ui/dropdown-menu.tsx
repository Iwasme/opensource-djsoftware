import { IconCheck, IconChevronRight } from '@tabler/icons-react'
import * as React from 'react'
import { useDirection } from '@base-ui/react/direction-provider'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'

import { cn } from '@/lib/utils'

type DropdownMenuSize = 'sm' | 'default'

const SIZES = {

  sm: {
    panel: 'min-w-36 rounded-xl p-1',
    row: 'gap-1.5 rounded-sm px-1.5 py-1 text-sm',
    check: 'gap-1.5 rounded-sm py-1 ps-1.5 pe-8 text-sm',
    mark: 'end-2',
    inset: 'data-inset:ps-6.5',
    icon: "[&_svg:not([class*='size-'])]:size-3.5",
    label: 'px-1.5 py-1 text-xs',
    separator: '-mx-1 my-1',
    shortcut: 'text-xs',
  },
  default: {
    panel: 'min-w-48 rounded-xl p-1.5',
    row: 'min-h-8 gap-2 rounded-sm px-2.5 py-1.5 text-sm',
    check: 'min-h-8 gap-2 rounded-sm py-1.5 ps-2.5 pe-9 text-sm',
    mark: 'end-2.5',

    inset: 'data-inset:ps-8.5',
    icon: "[&_svg:not([class*='size-'])]:size-4",
    label: 'px-2.5 py-1 text-xs',
    separator: '-mx-1.5 my-1.5',
    shortcut: 'text-xs',
  },
} as const

const SizeContext = React.createContext<DropdownMenuSize>('default')

function useSize() {
  return SIZES[React.useContext(SizeContext)]
}

const ROW =
  'flex cursor-default items-center outline-hidden select-none focus:bg-muted focus:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0'

// Callers (and Radix) take `onOpenChange(open)`; Base UI's event details stay internal.
function DropdownMenu({
  onOpenChange,
  ...props
}: Omit<MenuPrimitive.Root.Props, 'onOpenChange'> & { onOpenChange?: (open: boolean) => void }) {
  return (
    <MenuPrimitive.Root
      data-slot="dropdown-menu"
      onOpenChange={(open) => onOpenChange?.(open)}
      {...props}
    />
  )
}

// Radix marks open parts with `data-state`; callers and tests still query it.
const openState = (props: React.ComponentPropsWithRef<'div'>, state: { open: boolean }) => (
  <div {...props} data-state={state.open ? 'open' : 'closed'} />
)
const checkedState = (props: React.ComponentPropsWithRef<'div'>, state: { checked: boolean }) => (
  <div {...props} data-state={state.checked ? 'checked' : 'unchecked'} />
)

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
}

// Radix `asChild`: the single child element is the rendered element.
function DropdownMenuTrigger({
  className,
  onPointerDown,
  asChild,
  children,
  render,
  ...props
}: MenuPrimitive.Trigger.Props & { asChild?: boolean }) {
  const [pressed, setPressed] = React.useState(false)
  const child = asChild && React.isValidElement(children) ? children : undefined

  React.useEffect(() => {
    if (!pressed) return

    const release = () => {
      setPressed(false)
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [pressed])

  return (
    <MenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      data-pressed={pressed || undefined}
      className={cn('select-none', className)}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (event.button === 0) setPressed(true)
      }}
      render={child ?? render}
      {...props}
    >
      {child ? undefined : children}
    </MenuPrimitive.Trigger>
  )
}

function DropdownMenuContent({
  className,
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 6,
  size,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<MenuPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'> & {
    size?: DropdownMenuSize
  }) {
  const inherited = React.useContext(SizeContext)
  const resolved = size ?? inherited

  return (
    <SizeContext.Provider value={resolved}>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          className="isolate z-[100] outline-none"
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
        >
          <MenuPrimitive.Popup
            data-slot="dropdown-menu-content"
            data-size={resolved}

            render={openState}
            className={cn(
              'z-50 max-h-(--available-height) w-(--anchor-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto border border-border bg-popover text-popover-foreground shadow-lg duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] outline-none data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95',
              SIZES[resolved].panel,
              className,
            )}
            {...props}
          />
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </SizeContext.Provider>
  )
}

const GroupContext = React.createContext(false)

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return (
    <GroupContext.Provider value>
      <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
    </GroupContext.Provider>
  )
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & {
  inset?: boolean
}) {
  const size = useSize()
  const grouped = React.useContext(GroupContext)
  const label = (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn('font-medium text-muted-foreground', size.label, size.inset, className)}
      {...props}
    />
  )

  // Base UI's group label needs a group around it; Radix's label did not.
  return grouped ? label : <MenuPrimitive.Group>{label}</MenuPrimitive.Group>
}

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  highlighted,
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean
  variant?: 'default' | 'destructive'

  highlighted?: boolean
}) {
  const size = useSize()

  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        ROW,
        size.row,
        size.inset,
        size.icon,
        'group/dropdown-menu-item relative not-data-[variant=destructive]:focus:**:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:*:[svg]:text-destructive',
        highlighted && 'bg-muted text-foreground',
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  highlighted,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean
  highlighted?: boolean
}) {
  const size = useSize()

  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      render={openState}
      className={cn(
        ROW,
        size.row,
        size.inset,
        size.icon,
        'not-data-[variant=destructive]:focus:**:text-foreground',
        highlighted === undefined
          ? 'data-open:bg-muted data-open:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground'
          : highlighted && 'bg-muted text-foreground',
        className,
      )}
      {...props}
    >
      {children}
      <IconChevronRight className="ms-auto rtl:-scale-x-100" />
    </MenuPrimitive.SubmenuTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  align = 'start',
  alignOffset = -5,
  side,
  sideOffset = 1,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  const direction = useDirection()

  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      align={align}
      alignOffset={alignOffset}
      side={side ?? (direction === 'rtl' ? 'left' : 'right')}
      sideOffset={sideOffset}
      className={cn('w-auto min-w-44 shadow-lg', className)}
      {...props}
    />
  )
}

type Stroke = {
  pointerId: number
  from: string

  origin: HTMLElement

  value: boolean

  before: readonly string[]
  painting: boolean
}

type CheckboxSelection = {
  id: string
  picked: readonly string[]
  multiple: boolean
  row: (
    value: string,
  ) => Pick<
    MenuPrimitive.CheckboxItem.Props,
    | 'onCheckedChange'
    | 'onPointerDown'
    | 'onPointerMove'
    | 'onPointerUp'
    | 'onPointerCancel'
    | 'onLostPointerCapture'
  >
}

const CheckboxSelectionContext = React.createContext<CheckboxSelection | null>(null)

function DropdownMenuCheckboxGroup({
  value,
  defaultValue,
  onValueChange,
  multiple = true,
  className,
  ...props
}: Omit<MenuPrimitive.Group.Props, 'defaultValue'> & {
  value?: readonly string[]
  defaultValue?: readonly string[]
  onValueChange?: (value: readonly string[]) => void
  multiple?: boolean
}) {
  const id = React.useId()
  const [own, setOwn] = React.useState<readonly string[]>(defaultValue ?? [])
  const picked = value ?? own
  const write = (next: readonly string[]) => {
    if (value === undefined) setOwn(next)
    onValueChange?.(next)
  }

  const stroke = React.useRef<Stroke | null>(null)

  const absorb = React.useRef(false)
  const [painting, setPainting] = React.useState(false)

  const begin = (event: React.PointerEvent<HTMLElement>, from: string) => {
    if (!multiple || event.button !== 0) return

    if (stroke.current?.painting) return
    stroke.current = {
      pointerId: event.pointerId,
      from,
      origin: event.currentTarget,
      value: !picked.includes(from),
      before: picked,
      painting: false,
    }
  }

  const extend = (event: React.PointerEvent<HTMLElement>) => {
    const current = stroke.current
    if (!current || event.pointerId !== current.pointerId) return

    const box = event.currentTarget.getBoundingClientRect()
    const under = document
      .elementFromPoint(box.left + box.width / 2, event.clientY)
      ?.closest<HTMLElement>(`[data-selection="${CSS.escape(id)}"]`)
    const to = under?.dataset.value
    if (to === undefined) return

    if (!current.painting) {
      if (to === current.from) return
      current.painting = true
      current.origin.setPointerCapture(event.pointerId)
      setPainting(true)
    }

    const order = [
      ...document.querySelectorAll<HTMLElement>(`[data-selection="${CSS.escape(id)}"]`),
    ].map((row) => row.dataset.value)
    const start = order.indexOf(current.from)
    const end = order.indexOf(to)
    if (start === -1 || end === -1) return
    const run = order.slice(Math.min(start, end), Math.max(start, end) + 1) as string[]
    write(
      current.value
        ? [...current.before, ...run.filter((entry) => !current.before.includes(entry))]
        : current.before.filter((chosen) => !run.includes(chosen)),
    )
  }

  const end = (event: React.PointerEvent<HTMLElement>) => {
    const current = stroke.current
    if (current?.pointerId !== event.pointerId) return

    absorb.current = current.painting
    stroke.current = null
    setPainting(false)
  }

  const selection: CheckboxSelection = {
    id,
    picked,
    multiple,
    row: (row) => ({
      onCheckedChange: (next) => {
        if (absorb.current) {
          absorb.current = false
          return
        }
        if (!multiple) write([row])
        else write(next ? [...picked, row] : picked.filter((chosen) => chosen !== row))
      },
      onPointerDown: (event) => begin(event, row),
      onPointerMove: extend,
      onPointerUp: end,

      onPointerCancel: end,
      onLostPointerCapture: end,
    }),
  }

  return (
    <CheckboxSelectionContext.Provider value={selection}>
      <MenuPrimitive.Group
        data-slot="dropdown-menu-checkbox-group"
        data-painting={painting || undefined}
        className={cn('data-painting:select-none', className)}
        {...props}
      />
    </CheckboxSelectionContext.Provider>
  )
}

type DropdownMenuIndicator = 'check' | 'circle'

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  closeOnClick,
  inset,
  marked = true,
  indicator = 'check',
  value,
  onCheckedChange,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  inset?: boolean
  marked?: boolean
  indicator?: DropdownMenuIndicator

  value?: string
}) {
  const size = useSize()
  const selection = React.useContext(CheckboxSelectionContext)
  const grouped = selection !== null && value !== undefined ? selection : null
  const row = grouped?.row(value!)
  const mark = marked ? indicator : null

  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      data-selection={grouped?.id}
      data-value={value}
      className={cn(
        ROW,
        mark === 'check' ? size.check : size.row,
        size.inset,
        size.icon,
        'group/dropdown-menu-checkbox-item relative focus:**:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50',

        grouped?.multiple && 'touch-none',
        className,
      )}
      render={checkedState}
      checked={grouped ? grouped.picked.includes(value!) : checked}
      closeOnClick={closeOnClick ?? (grouped ? !grouped.multiple : undefined)}
      onCheckedChange={(next, details) => {
        row?.onCheckedChange?.(next, details)
        onCheckedChange?.(next, details)
      }}
      onPointerDown={(event) => {
        row?.onPointerDown?.(event)
        onPointerDown?.(event)
      }}
      onPointerMove={(event) => {
        row?.onPointerMove?.(event)
        onPointerMove?.(event)
      }}
      onPointerUp={(event) => {
        row?.onPointerUp?.(event)
        onPointerUp?.(event)
      }}
      onPointerCancel={(event) => {
        row?.onPointerCancel?.(event)
        onPointerCancel?.(event)
      }}
      onLostPointerCapture={(event) => {
        row?.onLostPointerCapture?.(event)
        onLostPointerCapture?.(event)
      }}
      {...props}
    >
      {mark === 'circle' ? (
        <span
          aria-hidden

          className="grid size-5 shrink-0 place-items-center rounded-full border border-input transition-colors duration-150 ease-out group-data-checked/dropdown-menu-checkbox-item:border-transparent group-data-checked/dropdown-menu-checkbox-item:bg-primary motion-reduce:transition-none [&_svg]:stroke-primary-foreground"
        >
          <MenuPrimitive.CheckboxItemIndicator className="grid">
            <IconCheck className="size-3.5" />
          </MenuPrimitive.CheckboxItemIndicator>
        </span>
      ) : null}
      {mark === 'check' ? (
        <span className={cn('pointer-events-none absolute', size.mark)}>
          <MenuPrimitive.CheckboxItemIndicator>
            <IconCheck />
          </MenuPrimitive.CheckboxItemIndicator>
        </span>
      ) : null}
      {children}
    </MenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  marked = true,
  ...props
}: MenuPrimitive.RadioItem.Props & {
  inset?: boolean

  marked?: boolean
}) {
  const size = useSize()

  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      render={checkedState}
      data-inset={inset}
      className={cn(
        ROW,
        marked ? size.check : size.row,
        size.inset,
        size.icon,
        'relative focus:**:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      {marked ? (
        <span className={cn('pointer-events-none absolute', size.mark)}>
          <MenuPrimitive.RadioItemIndicator>
            <IconCheck />
          </MenuPrimitive.RadioItemIndicator>
        </span>
      ) : null}
      {children}
    </MenuPrimitive.RadioItem>
  )
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  const size = useSize()

  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"

      className={cn('h-px bg-border', size.separator, className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  const size = useSize()

  return (
    <span
      data-slot="dropdown-menu-shortcut"

      className={cn(
        'ms-auto tracking-widest text-muted-foreground rtl:tracking-normal',
        size.shortcut,
        className,
      )}
      {...props}
    />
  )
}

export type { DropdownMenuIndicator, DropdownMenuSize }
export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxGroup,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
