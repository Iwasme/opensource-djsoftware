import * as React from 'react'
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'

import { cn } from '@/lib/utils'

// Callers (and Radix) take `onOpenChange(open)`; Base UI's event details stay internal.
function Popover({
  onOpenChange,
  ...props
}: Omit<PopoverPrimitive.Root.Props, 'onOpenChange'> & { onOpenChange?: (open: boolean) => void }) {
  return (
    <PopoverPrimitive.Root
      data-slot="popover"
      onOpenChange={(open) => onOpenChange?.(open)}
      {...props}
    />
  )
}

// Radix `asChild`: the single child element is the rendered element.
function PopoverTrigger({
  asChild,
  children,
  render,
  ...props
}: PopoverPrimitive.Trigger.Props & { asChild?: boolean }) {
  const child = asChild && React.isValidElement(children) ? children : undefined
  return (
    <PopoverPrimitive.Trigger data-slot="popover-trigger" render={child ?? render} {...props}>
      {child ? undefined : children}
    </PopoverPrimitive.Trigger>
  )
}

// Radix marks open parts with `data-state`; callers and tests still query it.
const radixState = (props: React.ComponentPropsWithRef<'div'>, state: { open: boolean }) => (
  <div {...props} data-state={state.open ? 'open' : 'closed'} />
)

function PopoverContent({
  children,
  className,
  align = 'center',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 8,
  collisionAvoidance,
  anchor,
  positionMethod,
  positionerClassName,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    | 'align'
    | 'alignOffset'
    | 'side'
    | 'sideOffset'
    | 'collisionAvoidance'
    | 'anchor'
    | 'positionMethod'
  > & {
    /** Classes for the positioner that wraps the panel. */
    positionerClassName?: string
  }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionAvoidance={collisionAvoidance}
        anchor={anchor}
        positionMethod={positionMethod}
        arrowPadding={14}
        className={cn('isolate z-[100]', positionerClassName)}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            'popover-panel z-50 w-72 origin-(--transform-origin) rounded-xl border border-border bg-popover p-2.5 text-sm text-popover-foreground shadow-lg outline-hidden',
            className,
          )}
          render={radixState}
          {...props}
        >
          <PopoverPrimitive.Arrow data-slot="popover-arrow" className="popover-arrow" />
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="popover-header"
      className={cn('mb-2.5 flex flex-col gap-0.5 text-sm', className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn('text-base font-medium', className)}
      {...props}
    />
  )
}

function PopoverDescription({ className, ...props }: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn('text-muted-foreground', className)}
      {...props}
    />
  )
}

export { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger }
