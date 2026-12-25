import { IconX } from '@tabler/icons-react'
import * as React from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { cva, type VariantProps } from 'class-variance-authority'

import { HUD_MOTION, HUD_SURFACE } from '@/lib/hud'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

type DialogStack = { nested: number }

const DialogStackContext = React.createContext<DialogStack | null>(null)

// Callers (and Radix) take `onOpenChange(open)`; Base UI's event details stay internal.
type DialogProps = Omit<DialogPrimitive.Root.Props, 'onOpenChange'> & {
  onOpenChange?: (open: boolean) => void
}

function Dialog({ onOpenChange, ...props }: DialogProps) {
  const [stack] = React.useState<DialogStack>(() => ({ nested: 0 }))
  return (
    <DialogStackContext.Provider value={stack}>
      <DialogPrimitive.Root
        data-slot="dialog"
        onOpenChange={(open, details) => {
          // A press that lands on a dialog opened above this one must not close this one.
          if (!open && stack.nested > 0 && details.reason === 'outside-press') {
            details.cancel()
            return
          }
          onOpenChange?.(open)
        }}
        {...props}
      />
    </DialogStackContext.Provider>
  )
}

// Radix `asChild`: the single child element is the rendered element.
function DialogTrigger({
  asChild,
  children,
  render,
  ...props
}: DialogPrimitive.Trigger.Props & { asChild?: boolean }) {
  const child = asChild && React.isValidElement(children) ? children : undefined
  return (
    <DialogPrimitive.Trigger data-slot="dialog-trigger" render={child ?? render} {...props}>
      {child ? undefined : children}
    </DialogPrimitive.Trigger>
  )
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  asChild,
  children,
  render,
  ...props
}: DialogPrimitive.Close.Props & { asChild?: boolean }) {
  const child = asChild && React.isValidElement(children) ? children : undefined
  return (
    <DialogPrimitive.Close data-slot="dialog-close" render={child ?? render} {...props}>
      {child ? undefined : children}
    </DialogPrimitive.Close>
  )
}

// Radix marks open parts with `data-state`; callers and tests still query it.
const radixState = (props: React.ComponentPropsWithRef<'div'>, state: { open: boolean }) => (
  <div {...props} data-state={state.open ? 'open' : 'closed'} />
)

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 isolate z-50 bg-black/25 duration-150 ease-out dark:bg-black/55 data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0',
        className,
      )}
      render={radixState}
      {...props}
    />
  )
}

// No default width step: callers set `max-w-*` / `sm:max-w-*`, and the base `max-w-[390px]` yields to either.
const dialogContentVariants = cva(
  [
    'fixed top-1/2 left-1/2 z-50 grid max-h-[90vh] w-[calc(100%-2rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 gap-5 overflow-y-auto rounded-2xl p-6 text-[0.875rem] leading-[1.45]',
    HUD_SURFACE,
  ],
  {
    variants: {
      size: {
        sm: 'max-w-sm',
        md: 'max-w-2xl',
        lg: 'max-w-3xl',
        xl: 'max-w-4xl',

        promo: 'gap-0 p-3 pb-7',
      },
    },
  },
)

const DIALOG_SETTLE = cn(
  'z-[52] transition-[scale,opacity,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]',
  'data-starting-style:scale-[0.99] data-starting-style:opacity-0 data-starting-style:blur-[1px]',
  'data-ending-style:opacity-0 data-ending-style:duration-150',
  'motion-reduce:data-starting-style:scale-100 motion-reduce:data-starting-style:blur-none',
)

const DIALOG_STEP_BACK =
  'transition-[scale,translate,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-[opacity]'
const DIALOG_STEPPED_BACK =
  'data-nested-dialog-open:scale-[0.97] data-nested-dialog-open:-translate-y-[calc(50%+1.125rem)] data-nested-dialog-open:opacity-50'

type DialogLayer = { stack: DialogStack | null; opened: (stepBack: boolean) => void }

const DialogLayerContext = React.createContext<DialogLayer | null>(null)

type DialogContentProps = DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** Whether a dialog opened above this one steps this one back. */
  stepBack?: boolean
} & VariantProps<typeof dialogContentVariants>

function DialogLayerPopup({
  className,
  children,
  showCloseButton = true,
  stepBack = true,
  size,
  ...props
}: DialogContentProps) {
  const parent = React.useContext(DialogLayerContext)
  const stack = React.useContext(DialogStackContext)
  const nested = parent !== null

  const [beneath, setBeneath] = React.useState({ stepBack: false, stacked: false })
  const layer = React.useMemo<DialogLayer>(
    () => ({
      stack,
      opened: (on) =>
        setBeneath((was) =>
          was.stepBack === on && (was.stacked || !on)
            ? was
            : { stepBack: on, stacked: was.stacked || on },
        ),
    }),
    [stack],
  )

  React.useLayoutEffect(() => {
    parent?.opened(stepBack)
  }, [parent, stepBack])

  React.useLayoutEffect(() => {
    const beneath = parent?.stack
    if (!beneath) return
    beneath.nested += 1
    return () => {
      beneath.nested -= 1
    }
  }, [parent])

  return (
    <>
      {/* A dialog above another gets its own backdrop, unless the one beneath steps back. */}
      <DialogOverlay
        forceRender={nested}
        className={cn(nested && 'z-[51]', nested && stepBack && 'bg-transparent dark:bg-transparent')}
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          dialogContentVariants({ size }),
          nested ? DIALOG_SETTLE : HUD_MOTION,
          beneath.stacked && DIALOG_STEP_BACK,
          beneath.stepBack && DIALOG_STEPPED_BACK,
          className,
        )}
        render={radixState}
        {...props}
      >
        <DialogLayerContext.Provider value={layer}>{children}</DialogLayerContext.Provider>
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute end-3.5 top-3.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-out hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
          >
            <IconX className="size-3.5" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </>
  )
}

function DialogContent(props: DialogContentProps) {
  return (
    <DialogPortal>
      <DialogLayerPopup {...props} />
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-1 [&_p]:w-9/10', className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg bg-foreground/5 px-3 text-sm text-foreground hover:bg-foreground/10">
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

const dialogTitleVariants = cva('font-semibold tracking-[-0.015em] text-balance', {
  variants: {
    size: {
      default: 'text-[1.0625rem] leading-[1.25]',
      lg: 'text-2xl leading-tight',
    },
  },
  defaultVariants: {
    size: 'default',
  },
})

function DialogTitle({
  className,
  size,
  ...props
}: DialogPrimitive.Title.Props & VariantProps<typeof dialogTitleVariants>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(dialogTitleVariants({ size }), className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        'text-[0.8125rem] leading-[1.5] text-pretty text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground',
        className,
      )}
      {...props}
    />
  )
}

// A press outside never dismisses an alert dialog, as in Radix.
function AlertDialog(props: DialogProps) {
  return <Dialog disablePointerDismissal {...props} />
}

function AlertDialogContent({ className, ...props }: React.ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent
      role="alertdialog"
      data-slot="alert-dialog-content"
      className={cn(className)}
      {...props}
    />
  )
}

type AlertDialogButtonProps = Omit<
  React.ComponentProps<typeof DialogClose>,
  'asChild' | 'render' | 'className'
> &
  Pick<React.ComponentProps<typeof Button>, 'variant' | 'size'> & { className?: string }

function AlertDialogCancel({
  className,
  variant = 'outline',
  size = 'default',
  ...props
}: AlertDialogButtonProps) {
  return (
    <DialogClose
      data-slot="alert-dialog-cancel"
      className={cn(className)}
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  )
}

// Radix's Action closes the dialog on click. A caller that paints it `bg-destructive` means the destructive button.
function AlertDialogAction({
  className,
  variant = className?.includes('bg-destructive') ? 'destructive' : 'default',
  size = 'default',
  ...props
}: AlertDialogButtonProps) {
  return (
    <DialogClose
      data-slot="alert-dialog-action"
      className={cn(className)}
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  DialogDescription as AlertDialogDescription,
  DialogFooter as AlertDialogFooter,
  DialogHeader as AlertDialogHeader,
  DialogOverlay as AlertDialogOverlay,
  DialogPortal as AlertDialogPortal,
  DialogTitle as AlertDialogTitle,
  DialogTrigger as AlertDialogTrigger,
}
