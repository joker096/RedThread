import { ViewStyle, TextStyle, ImageStyle, StyleProp } from 'react-native';

export type RNViewStyle = ViewStyle;
export type RNTextStyle = TextStyle;
export type RNImageStyle = ImageStyle;
export type RNStyleProp<T> = StyleProp<T>;

export const flexDirection = {
  row: 'row' as const,
  column: 'column' as const,
  rowReverse: 'row-reverse' as const,
  columnReverse: 'column-reverse' as const,
};

export const alignItems = {
  flexStart: 'flex-start' as const,
  flexEnd: 'flex-end' as const,
  center: 'center' as const,
  stretch: 'stretch' as const,
  baseline: 'baseline' as const,
};

export const justifyContent = {
  flexStart: 'flex-start' as const,
  flexEnd: 'flex-end' as const,
  center: 'center' as const,
  spaceBetween: 'space-between' as const,
  spaceAround: 'space-around' as const,
  spaceEvenly: 'space-evenly' as const,
};

export const fontWeight = {
  normal: 'normal' as const,
  bold: 'bold' as const,
  '100': '100' as const,
  '200': '200' as const,
  '300': '300' as const,
  '400': '400' as const,
  '500': '500' as const,
  '600': '600' as const,
  '700': '700' as const,
  '800': '800' as const,
  '900': '900' as const,
};

export const overflow = {
  visible: 'visible' as const,
  hidden: 'hidden' as const,
  scroll: 'scroll' as const,
};

export function style<T extends object>(obj: T): T {
  return obj;
}