// CSS resolves these values at paint time, so changing theme does not reset chart state.
export const chartInk = {
  blue: 'hsl(var(--chart-blue))',
  green: 'hsl(var(--chart-green))',
  teal: 'hsl(var(--chart-teal))',
  amber: 'hsl(var(--chart-amber))',
  violet: 'hsl(var(--chart-violet))',
  rose: 'hsl(var(--chart-rose))',
  neutral: 'hsl(var(--chart-neutral))',
} as const
