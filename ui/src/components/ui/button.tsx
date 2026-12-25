import * as React from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'

import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

const buttonVariants = cva(

  "group/button relative isolate inline-flex shrink-0 items-center justify-center rounded-lg bg-clip-padding text-sm font-medium whitespace-nowrap transition-ring outline-none select-none before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:border before:border-transparent before:transition-[scale,background-color,border-color] before:duration-150 before:ease-out focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:before:transition-none active:not-aria-[haspopup]:not-data-[variant=push]:before:scale-[0.985] data-pressed:not-data-[variant=push]:before:scale-[0.985] [&.w-full]:motion-safe:active:not-aria-[haspopup]:not-data-[variant=push]:before:scale-[0.997_0.985] [&.w-full]:motion-safe:data-pressed:not-data-[variant=push]:before:scale-[0.997_0.985] motion-reduce:active:before:scale-100 motion-reduce:data-pressed:before:scale-100 disabled:pointer-events-none disabled:opacity-50 aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {

        default: 't-raise t-raise-primary text-primary-foreground',
        outline: 't-raise t-raise-outline text-foreground',
        secondary: 't-raise t-raise-secondary text-secondary-foreground',

        ghost:
          'text-foreground hover:before:bg-foreground/7 aria-expanded:before:bg-foreground/7 active:not-aria-[haspopup]:before:bg-foreground/12 data-pressed:before:bg-foreground/12',

        destructive:
          't-raise t-raise-destructive text-destructive-foreground focus-visible:ring-destructive/40',
        link: 'text-primary underline-offset-4 hover:underline',

        push: [
          't-push',

          'text-foreground before:border-(color:--push-face) before:bg-background hover:before:bg-muted aria-expanded:before:bg-muted dark:before:bg-[color-mix(in_oklch,hsl(var(--secondary)),hsl(var(--foreground))_10%)] dark:hover:before:bg-[color-mix(in_oklch,hsl(var(--secondary)),hsl(var(--foreground))_18%)] dark:aria-expanded:before:bg-[color-mix(in_oklch,hsl(var(--secondary)),hsl(var(--foreground))_10%)]',

          '[--push-face:color-mix(in_oklch,hsl(var(--border)),black_6%)] dark:[--push-face:color-mix(in_oklch,hsl(var(--secondary)),black_38%)]',
          'shadow-[0_var(--push-lift)_0_0_var(--push-face),0_7px_8px_-6px_var(--push-cast)]',

          'before:shadow-[inset_0_1px_0_0_var(--push-sheen)]',
          'hover:-translate-y-(--push-hover) hover:shadow-[0_calc(var(--push-lift)_+_var(--push-hover))_0_0_var(--push-face),0_9px_11px_-7px_var(--push-cast)]',
          'active:translate-y-(--push-travel) active:shadow-[0_calc(var(--push-lift)_-_var(--push-travel))_0_0_var(--push-face),0_2px_3px_-2px_var(--push-cast)]',

          '[--push-cast:rgb(0_0_0/0.08)] dark:[--push-cast:rgb(0_0_0/0.5)]',

          '[--push-sheen:rgb(255_255_255/0.16)] dark:[--push-sheen:rgb(255_255_255/0.28)]',
        ],
      },
      // Rellay's control scale on Kobra's names: every header, toolbar and row
      // button is 32px with 13px text and a 14px icon, so `default` and `sm`
      // are that one size; `lg` is the 40px form action. `xs` and the icon
      // sizes are Kobra's.
      size: {
        default:
          "h-8 gap-1.5 px-3 text-[13px] has-data-[icon=inline-end]:pe-2.5 has-data-[icon=inline-start]:ps-2.5 [&_svg:not([class*='size-'])]:size-3.5",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-3 text-[13px] has-data-[icon=inline-end]:pe-2.5 has-data-[icon=inline-start]:ps-2.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-10 gap-2 px-5 text-sm has-data-[icon=inline-end]:pe-4 has-data-[icon=inline-start]:ps-4',
        icon: 'size-8',
        'icon-xs':
          "size-6 rounded-[min(var(--radius-md),10px)] [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-7 rounded-[min(var(--radius-md),12px)]',
        'icon-lg': 'size-9',
      },

      rounded: {
        true: 'rounded-full',
        false: '',
      },

      flat: {
        true: 't-flat',
        false: '',
      },
    },

    compoundVariants: [
      {
        rounded: true,
        size: 'xs',
        class: 'px-3 has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2',
      },
      {
        rounded: true,
        size: 'sm',
        class: 'px-3.5 has-data-[icon=inline-end]:pe-2.5 has-data-[icon=inline-start]:ps-2.5',
      },
      {
        rounded: true,
        size: 'default',
        class: 'px-3.5 has-data-[icon=inline-end]:pe-3 has-data-[icon=inline-start]:ps-3',
      },
      {
        rounded: true,
        size: 'lg',
        class: 'px-4 has-data-[icon=inline-end]:pe-3.5 has-data-[icon=inline-start]:ps-3.5',
      },
      {
        variant: 'default',
        flat: true,
        class: 'before:bg-primary hover:before:bg-primary/80',
      },
      {
        variant: 'outline',
        flat: true,
        class:
          'before:border-border before:bg-background hover:before:bg-muted aria-expanded:before:bg-muted dark:before:border-input dark:before:bg-input/30 dark:hover:before:bg-input/50',
      },
      {
        variant: 'secondary',
        flat: true,
        class:
          'before:bg-secondary hover:before:bg-[color-mix(in_oklch,hsl(var(--secondary)),hsl(var(--foreground))_5%)] aria-expanded:before:bg-secondary',
      },
      {
        variant: 'destructive',
        flat: true,
        class:
          'before:bg-destructive hover:before:bg-destructive/90 dark:before:bg-[color-mix(in_oklch,hsl(var(--destructive)),black_28%)] dark:hover:before:bg-[color-mix(in_oklch,hsl(var(--destructive)),black_18%)]',
      },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
      rounded: false,
      flat: false,
    },
  },
)

function BusySpinner({
  busy,
  children,
  className,
}: {
  busy: boolean
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      data-busy={busy || undefined}
      className={cn('grid place-items-center gap-[inherit]', className)}
    >

      <span className="busy-face busy-label col-start-1 row-start-1 inline-flex items-center justify-center gap-[inherit]">
        {children}
      </span>
      <span
        aria-hidden
        className="busy-face busy-spinner col-start-1 row-start-1 inline-flex items-center justify-center"
      >
        <Spinner variant="bars" className="text-current" />
      </span>
    </span>
  )
}

const dropPress = (event: React.MouseEvent) => event.preventDefault()

type ButtonProps = Omit<ButtonPrimitive.Props, 'ref'> &
  VariantProps<typeof buttonVariants> & {
    loading?: boolean
    // Radix-style: the single child element is rendered instead of a <button>.
    asChild?: boolean
  }

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = 'default',
    size = 'default',
    rounded = false,
    loading,
    onClick,
    children,
    flat = false,
    asChild = false,
    render,
    nativeButton,
    ...props
  },
  ref,
) {
  const child = asChild && React.isValidElement<{ children?: React.ReactNode }>(children) ? children : null
  const content = child ? child.props.children : children
  const shared = {
    'data-slot': 'button',
    'data-variant': variant,
    'aria-busy': loading || undefined,
    className: cn(buttonVariants({ variant, size, rounded, flat, className })),
  }
  const body =
    loading === undefined ? content : <BusySpinner busy={loading}>{content}</BusySpinner>

  // A link stays a link: Base UI's non-native button would add role="button" to it.
  if (child && child.type !== 'button') {
    return (
      <LinkButton
        ref={ref}
        child={child}
        elementProps={{ onClick: loading ? dropPress : onClick, ...shared, ...props }}
      >
        {body}
      </LinkButton>
    )
  }

  return (
    <ButtonPrimitive
      ref={ref}
      render={child ?? render}
      nativeButton={nativeButton}
      onClick={loading ? dropPress : onClick}
      {...shared}
      {...props}
    >
      {body}
    </ButtonPrimitive>
  )
})

const LinkButton = React.forwardRef<
  HTMLElement,
  { child: React.ReactElement; elementProps: Record<string, unknown>; children: React.ReactNode }
>(function LinkButton({ child, elementProps, children }, ref) {
  return useRender({ render: child, ref, props: { ...elementProps, children } })
})

export { Button, BusySpinner, buttonVariants }
export type { ButtonProps }
