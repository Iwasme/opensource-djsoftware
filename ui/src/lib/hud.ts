/** Surface shared by every floating panel: popovers, menus and dialogs. */
export const HUD_SURFACE =
  'border border-black/[0.09] bg-popover/95 text-popover-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06),0_12px_28px_-8px_rgb(0_0_0/0.22),0_32px_64px_-24px_rgb(0_0_0/0.28)] backdrop-blur-xl outline-none dark:border-white/[0.10] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_16px_36px_-8px_rgb(0_0_0/0.65),0_40px_80px_-24px_rgb(0_0_0/0.7)]'

/** Entrance and exit shared by every floating panel. */
export const HUD_MOTION =
  'transition-[scale,opacity] duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100'
