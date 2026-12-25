import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import { createContext, isValidElement, useContext } from 'react'

import { cn } from '@/lib/utils'

const TRAVEL = 'duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'

const CLOSE_DELAY = 140

const Provided = createContext(false)

function TooltipProvider({
  delayDuration,
  delay = delayDuration ?? 0,
  closeDelay = CLOSE_DELAY,
  ...props
}: TooltipPrimitive.Provider.Props & {
  /** Radix name for `delay`. */
  delayDuration?: number
}) {
  return (
    <Provided.Provider value>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delay={delay}
        closeDelay={closeDelay}
        {...props}
      />
    </Provided.Provider>
  )
}

function Tooltip<Payload>({ ...props }: TooltipPrimitive.Root.Props<Payload>) {
  const provided = useContext(Provided)
  const root = <TooltipPrimitive.Root data-slot="tooltip" {...props} />

  return provided ? root : <TooltipProvider>{root}</TooltipProvider>
}

// Radix `asChild`: the single child element is the rendered element.
function TooltipTrigger<Payload>({
  asChild,
  children,
  render,
  ...props
}: TooltipPrimitive.Trigger.Props<Payload> & { asChild?: boolean }) {
  const child = asChild && isValidElement(children) ? children : undefined
  return (
    <TooltipPrimitive.Trigger data-slot="tooltip-trigger" render={child ?? render} {...props}>
      {child ? undefined : children}
    </TooltipPrimitive.Trigger>
  )
}

const createTooltipHandle = TooltipPrimitive.createHandle

function TooltipContent({
  className,
  side = 'top',
  sideOffset = 6,
  align = 'center',
  alignOffset = 0,
  container,
  children,
  hidden,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'> &
  Pick<TooltipPrimitive.Portal.Props, 'container'>) {
  // The sidebar passes `hidden` to keep the label away while it is expanded.
  if (hidden) return null

  return (
    <TooltipPrimitive.Portal container={container}>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          'isolate z-[110] h-[var(--positioner-height)] w-[var(--positioner-width)] max-w-[var(--available-width)] transition-[top,right,bottom,left,transform] data-instant:transition-none motion-reduce:transition-none',
          TRAVEL,
        )}
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            'z-50 inline-flex h-[var(--popup-height,auto)] w-[var(--popup-width,auto)] max-w-xs origin-(--transform-origin) items-center justify-center gap-1.5 rounded-lg bg-foreground px-[var(--tooltip-inset)] py-1.5 text-[0.8125rem] font-medium text-background transition-[width,height,transform,opacity] [--tooltip-inset:0.625rem] has-data-[slot=kbd]:pe-1.5 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:duration-100 data-instant:transition-none data-starting-style:scale-95 data-starting-style:opacity-0 **:data-[slot=kbd]:h-[1.125rem] **:data-[slot=kbd]:min-w-[1.125rem] **:data-[slot=kbd]:rounded-sm **:data-[slot=kbd]:text-[0.6875rem] **:data-[slot=kbd-group]:gap-0.5 motion-reduce:transition-none dark:bg-popover dark:text-popover-foreground dark:shadow-[0_2px_8px_rgb(0_0_0/0.4)] dark:ring-1 dark:ring-white/15',
            TRAVEL,
            className,
          )}
          // Radix marks open parts with `data-state`; callers and tests still query it.
          render={(renderProps, state) => (
            <div {...renderProps} data-state={state.open ? 'open' : 'closed'} />
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

function TooltipArrow({ className, ...props }: TooltipPrimitive.Arrow.Props) {
  return (
    <TooltipPrimitive.Arrow
      data-slot="tooltip-arrow"
      className={cn(

        'absolute size-2 rotate-45 rounded-[1px] bg-foreground data-[side=bottom]:-top-1 data-[side=inline-end]:-start-1 data-[side=inline-start]:-end-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1 dark:bg-popover',
        className,
      )}
      {...props}
    />
  )
}

function TooltipViewport({ className, ...props }: TooltipPrimitive.Viewport.Props) {
  return (
    <TooltipPrimitive.Viewport
      data-slot="tooltip-viewport"
      className={cn(
        'relative -mx-[var(--tooltip-inset)] flex h-full w-[calc(100%+2*var(--tooltip-inset))] items-center justify-center overflow-clip px-[var(--tooltip-inset)]',
        '[&_[data-current]]:w-max [&_[data-previous]]:inset-0 [&_[data-previous]]:flex [&_[data-previous]]:items-center [&_[data-previous]]:justify-center',
        '[&_[data-current]]:whitespace-nowrap [&_[data-previous]]:whitespace-nowrap',
        '[&_[data-current]]:transition-[translate,opacity] [&_[data-previous]]:transition-[translate,opacity]',
        '[&_[data-current]]:duration-200 [&_[data-previous]]:duration-200',
        '[&_[data-current]]:ease-[cubic-bezier(0.22,1,0.36,1)] [&_[data-previous]]:ease-[cubic-bezier(0.22,1,0.36,1)]',

        "data-[activation-direction~='left']:[&_[data-current][data-starting-style]]:-translate-x-2 data-[activation-direction~='left']:[&_[data-current][data-starting-style]]:opacity-0",
        "data-[activation-direction~='right']:[&_[data-current][data-starting-style]]:translate-x-2 data-[activation-direction~='right']:[&_[data-current][data-starting-style]]:opacity-0",
        "data-[activation-direction~='left']:[&_[data-previous][data-ending-style]]:translate-x-2 data-[activation-direction~='left']:[&_[data-previous][data-ending-style]]:opacity-0",
        "data-[activation-direction~='right']:[&_[data-previous][data-ending-style]]:-translate-x-2 data-[activation-direction~='right']:[&_[data-previous][data-ending-style]]:opacity-0",
        "data-[activation-direction~='down']:[&_[data-current][data-starting-style]]:translate-y-[70%] data-[activation-direction~='down']:[&_[data-current][data-starting-style]]:opacity-0",
        "data-[activation-direction~='up']:[&_[data-current][data-starting-style]]:-translate-y-[70%] data-[activation-direction~='up']:[&_[data-current][data-starting-style]]:opacity-0",
        "data-[activation-direction~='down']:[&_[data-previous][data-ending-style]]:-translate-y-[70%] data-[activation-direction~='down']:[&_[data-previous][data-ending-style]]:opacity-0",
        "data-[activation-direction~='up']:[&_[data-previous][data-ending-style]]:translate-y-[70%] data-[activation-direction~='up']:[&_[data-previous][data-ending-style]]:opacity-0",
        '[[data-instant]_&_[data-current]]:transition-none [[data-instant]_&_[data-previous]]:transition-none',

        'motion-reduce:[&_[data-current]]:transition-none motion-reduce:[&_[data-previous]]:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export {
  createTooltipHandle,
  Tooltip,
  TooltipArrow,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
  TooltipViewport,
}
