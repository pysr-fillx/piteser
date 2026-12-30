// Local shadcn/ui Base UI button with Piteser's size and surface tokens.
import { Button as Primitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...values: ClassValue[]) {
  return twMerge(clsx(values))
}

const styles = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[9px] text-sm font-medium transition-colors outline-none disabled:opacity-50 disabled:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        outline:
          'control border border-line bg-panel text-ink hover:bg-hover aria-expanded:bg-hover',
        ghost: 'text-muted hover:text-ink hover:bg-hover aria-expanded:bg-hover',
        solid: 'bg-accent text-white hover:brightness-110',
      },
      size: {
        default: 'h-9 px-3',
        icon: 'size-9',
        small: 'h-8 px-2.5 text-[13px]',
      },
    },
    defaultVariants: { variant: 'outline', size: 'default' },
  },
)

type ButtonProps = Omit<Primitive.Props, 'className'> &
  VariantProps<typeof styles> & { className?: string }
export function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <Primitive data-slot="button" className={cn(styles({ variant, size }), className)} {...props} />
  )
}
