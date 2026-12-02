import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * tailwind-merge must know the theme's own font sizes (tailwind.config.ts fontSize). Without this it reads
 * `text-body` as a colour and drops the colour next to it: the primary button lost `text-ink-0` and its label fell
 * back to the light body colour on lamp gold (low contrast).
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['display-xl', 'display-lg', 'display-md', 'title', 'heading', 'body', 'body-sm', 'caption', 'tag', 'ledger'] }],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
