import { StyleSheet, ViewStyle, TextStyle, ImageStyle } from 'react-native';
import { Theme } from './index';

export type NamedStyles<T> = {
  [P in keyof T]: ViewStyle | TextStyle | ImageStyle;
};

export function createThemedStyles<T extends NamedStyles<T>>(
  theme: Theme,
  styles: (theme: Theme) => T
): T {
  return StyleSheet.create(styles(theme));
}

export function themed<T>(theme: Theme, style: (theme: Theme) => T): T {
  return style(theme);
}