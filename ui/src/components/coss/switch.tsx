import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type React from "react";

import { cn } from "@/lib/utils";

/** Coss UI Switch (kits/coss-ui/ui/switch.tsx) with elastic active thumb stretch */
export function CossSwitch({
  className,
  ...props
}: SwitchPrimitive.Root.Props): React.ReactElement {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[1.5px] outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-disabled:cursor-not-allowed data-checked:bg-phosphor data-unchecked:bg-foreground/15 data-disabled:opacity-60",
        className
      )}
      data-slot="switch"
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block size-[15px] origin-left rounded-full bg-white shadow-xs transition-[translate,transform] duration-150 ease-out will-change-transform in-[[role=switch]:active]:scale-x-110 data-checked:translate-x-[14px]"
        )}
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}
