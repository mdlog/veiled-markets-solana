import { Moon, Sun } from 'lucide-react'
import { useThemeStore } from '@/lib/theme'
import { cn } from '@/lib/utils'

/**
 * Switches between the light theme (the default) and the dark one; the choice is kept in this browser. The icon shows
 * the theme a click goes to, and the label says it.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useThemeStore((s) => s.theme)
  const toggle = useThemeStore((s) => s.toggleTheme)
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      data-testid="theme-toggle"
      className={cn(
        'p-2.5 rounded-xl text-surface-400 hover:text-white hover:bg-white/[0.04] transition-all duration-200',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400',
        className,
      )}
    >
      {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
    </button>
  )
}
