import { Platform } from 'react-native';

export const Typography = {
  fontFamily: {
    regular: Platform.OS === 'ios' ? 'SF Pro Text' : 'Roboto',
    medium: Platform.OS === 'ios' ? 'SF Pro Text' : 'Roboto',
    bold: Platform.OS === 'ios' ? 'SF Pro Text' : 'Roboto',
    black: Platform.OS === 'ios' ? 'SF Pro Text' : 'Roboto',
    heading: Platform.OS === 'ios' ? 'SF Pro Display' : 'Roboto',
  },
  fontWeight: {
    regular: '400' as const,
    medium: '500' as const,
    semibold: '600' as const,
    bold: '700' as const,
    black: '900' as const,
  },
  size: {
    xs: 11,
    sm: 13,
    md: 15,
    lg: 17,
    xl: 20,
    xxl: 24,
    xxxl: 30,
    display: 36,
  },
  lineHeight: {
    tight: 1.2,
    normal: 1.4,
    relaxed: 1.6,
  },
  letterSpacing: {
    tight: -0.02,
    normal: 0,
    wide: 0.02,
  },
} as const;

export type TypographyKeys = keyof typeof Typography.size;