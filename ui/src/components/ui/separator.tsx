import * as React from 'react'
import { Separator as SeparatorPrimitive } from '@base-ui/react/separator'

import { cn } from '@/lib/utils'

// forwardRef: React 18 has no ref-as-prop, and callers (sidebar) pass a ref.
const Separator = React.forwardRef<HTMLDivElement, SeparatorPrimitive.Props>(function Separator(
  { className, orientation = 'horizontal', ...props },
  ref,
) {
  return (
    <SeparatorPrimitive
      ref={ref}
      data-slot="separator"
      orientation={orientation}
      className={cn(
        'shrink-0 bg-foreground/15 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch',
        className,
      )}
      {...props}
    />
  )
})

export { Separator }
