export { Colors, type ColorScheme, type ColorKeys } from './colors';
export { Spacing, type SpacingKeys } from './spacing';
export { Typography, type TypographyKeys } from './typography';
export { createThemedStyles, themed } from './themedStyles';

export const createTheme = (colorScheme: ColorScheme) => ({
  colors: Colors[colorScheme],
  spacing: Spacing,
  typography: Typography,
});

export type Theme = ReturnType<typeof createTheme>;