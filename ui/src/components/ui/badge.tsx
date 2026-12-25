import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Kobra's Badge, with the faces of Rellay's chip: 22px tall, near-square,
 * 12px medium, a flat tint and no border. Neutral grey is the default
 * meaning; a tone names a category or a state. `outline` is Rellay's
 * property chip: a hairline box around a muted value. `[data-slot='badge']`
 * in index.css holds the size whatever text class a page passes.
 *
 * `default` is the green chip: the pages use it for what is on (active,
 * live, configured), which the main colour meant when it was green.
 * `solid` is the inverted chip, Rellay's selected state.
 */
const badgeVariants = cva(
  "group/badge inline-flex h-[22px] w-fit max-w-full min-w-0 shrink-0 items-center justify-center gap-1 rounded-sm border border-transparent px-2 text-xs font-medium whitespace-nowrap transition-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-tone-green-bg text-tone-green-fg",
        solid: "bg-primary text-primary-foreground",
        secondary: "bg-muted text-foreground",
        neutral: "bg-muted text-muted-foreground",
        destructive: "bg-tone-red-bg text-tone-red-fg",
        outline: "rounded-md border-border bg-transparent text-muted-foreground",
        ghost: "hover:bg-muted hover:text-muted-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        green: "bg-tone-green-bg text-tone-green-fg",
        teal: "bg-tone-teal-bg text-tone-teal-fg",
        sky: "bg-tone-sky-bg text-tone-sky-fg",
        blue: "bg-tone-blue-bg text-tone-blue-fg",
        indigo: "bg-tone-indigo-bg text-tone-indigo-fg",
        violet: "bg-tone-violet-bg text-tone-violet-fg",
        pink: "bg-tone-pink-bg text-tone-pink-fg",
        red: "bg-tone-red-bg text-tone-red-fg",
        orange: "bg-tone-orange-bg text-tone-orange-fg",
        yellow: "bg-tone-yellow-bg text-tone-yellow-fg",
        amber: "bg-tone-yellow-bg text-tone-yellow-fg",
        grey: "bg-tone-grey-bg text-tone-grey-fg",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export type BadgeProps = useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>;

function Badge({ className, variant = "default", render, ...props }: BadgeProps) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">({ className: cn(badgeVariants({ variant }), className) }, props),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
