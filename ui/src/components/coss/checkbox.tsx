import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import type React from "react";

import { cn } from "@/lib/utils";

/** Coss UI Checkbox (kits/coss-ui/ui/checkbox.tsx) restyled to Ferrite's neutral & phosphor tokens */
export function CossCheckbox({
  className,
  ...props
}: CheckboxPrimitive.Root.Props): React.ReactElement {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-background/80 outline-none ring-ring transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-background hover:border-foreground/30 data-checked:border-phosphor data-checked:bg-phosphor data-indeterminate:border-phosphor data-indeterminate:bg-phosphor data-disabled:cursor-not-allowed data-disabled:opacity-60 dark:not-data-checked:not-data-indeterminate:bg-white/[0.03]",
        className
      )}
      data-slot="checkbox"
      {...props}
    >
      <CheckboxPrimitive.Indicator
        className="absolute -inset-px flex items-center justify-center rounded-[4px] text-white data-unchecked:hidden"
        data-slot="checkbox-indicator"
        render={(
          indicatorProps: React.ComponentProps<"span">,
          state: CheckboxPrimitive.Indicator.State
        ) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <svg
                aria-hidden="true"
                className="size-2.5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="3"
                viewBox="0 0 24 24"
              >
                <path d="M5.252 12h13.496" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                className="size-2.5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="3.2"
                viewBox="0 0 24 24"
              >
                <path d="M5.252 12.7 10.2 18.63 18.748 5.37" />
              </svg>
            )}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}
