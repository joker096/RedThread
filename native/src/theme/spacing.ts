export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  icon: 24,
  iconLarge: 28,
  header: 56,
  bottomTab: 88,
  card: 16,
  screenPadding: 16,
  borderRadius: {
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    xxl: 24,
    full: 9999,
  },
} as const;

export type SpacingKeys = keyof typeof Spacing;