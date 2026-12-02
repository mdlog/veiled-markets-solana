import type { Config } from 'tailwindcss'

/** Colours are RGB triplets in src/styles/tokens.css so opacity modifiers work (bg-lamp/10). */
const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    screens: { sm: '640px', md: '768px', lg: '1024px', xl: '1280px' },
    extend: {
      colors: {
        ink: { 0: v('ink-0'), 1: v('ink-1'), 2: v('ink-2'), 3: v('ink-3') },
        ivory: v('ivory'),
        text: v('text'),
        muted: v('muted'),
        faint: v('faint'),
        day: { DEFAULT: v('day'), dim: v('day-dim') },
        lamp: { DEFAULT: v('lamp'), dim: v('lamp-dim') },
        veil: v('veil-deep'),
        yes: v('yes'),
        no: v('no'),
        warn: v('warn'),
        danger: v('danger'),
      },
      borderColor: {
        line: 'rgba(255,255,255,0.08)',
        'line-strong': 'rgba(255,255,255,0.14)',
      },
      fontFamily: {
        serif: ['"Instrument Serif"', 'Georgia', 'serif'],
        sans: ['"Instrument Sans Variable"', '"Instrument Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        'display-xl': ['clamp(2.75rem, 6.2vw, 5.25rem)', { lineHeight: '1', letterSpacing: '-0.02em' }],
        'display-lg': ['clamp(2.25rem, 4.4vw, 3.5rem)', { lineHeight: '1.05', letterSpacing: '-0.015em' }],
        'display-md': ['2rem', { lineHeight: '1.1', letterSpacing: '-0.01em' }],
        title: ['1.375rem', { lineHeight: '1.3', fontWeight: '600' }],
        heading: ['1.0625rem', { lineHeight: '1.4', fontWeight: '600' }],
        body: ['1rem', { lineHeight: '1.6' }],
        'body-sm': ['0.875rem', { lineHeight: '1.5' }],
        caption: ['0.8125rem', { lineHeight: '1.45' }],
        tag: ['0.6875rem', { lineHeight: '1', letterSpacing: '0.12em', fontWeight: '600' }],
        ledger: ['0.8125rem', { lineHeight: '1.5' }],
      },
      borderRadius: { ctl: '6px', panel: '10px', stamp: '2px' },
      maxWidth: { page: '1240px' },
      transitionTimingFunction: {
        enter: 'cubic-bezier(0.16, 1, 0.3, 1)',
        veil: 'cubic-bezier(0.65, 0, 0.35, 1)',
      },
      boxShadow: {
        panel: 'inset 0 1px 0 rgba(255,255,255,0.03)',
        dialog: '0 24px 80px -24px rgba(0,0,0,0.8)',
      },
    },
  },
  plugins: [],
} satisfies Config
