import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type React from "react";

import { cn } from "@/lib/utils";

/** Coss UI borderless Badge (kits/coss-ui/ui/badge.tsx — obeys Rule 7.1 zero borders on badges) */
export const cossBadgeVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[5px] border-0 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
  {
    defaultVariants: {
      size: "default",
      variant: "secondary",
    },
    variants: {
      size: {
        default: "h-5 px-1.5 text-xs",
        sm: "h-4.5 px-1.5 text-[0.6875rem]",
        lg: "h-6 px-2 text-xs",
      },
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-foreground/[0.05] text-muted-foreground hover:text-foreground",
        ember: "bg-phosphor/14 text-phosphor-ink",
        success: "bg-success/14 text-success",
        destructive: "bg-destructive/12 text-destructive",
      },
    },
  }
);

export interface CossBadgeProps extends useRender.ComponentProps<"span"> {
  variant?: VariantProps<typeof cossBadgeVariants>["variant"];
  size?: VariantProps<typeof cossBadgeVariants>["size"];
}

export function CossBadge({
  className,
  variant,
  size,
  render,
  ...props
}: CossBadgeProps): React.ReactElement {
  const defaultProps = {
    className: cn(cossBadgeVariants({ className, size, variant })),
    "data-slot": "badge",
  };

  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(defaultProps, props),
    render,
  });
}
