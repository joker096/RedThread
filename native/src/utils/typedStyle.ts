import { ViewStyle, TextStyle, ImageStyle, StyleProp } from 'react-native';

export function vs<T extends ViewStyle>(style: T): StyleProp<ViewStyle> {
  return style;
}

export function ts<T extends TextStyle>(style: T): StyleProp<TextStyle> {
  return style;
}

export function is<T extends ImageStyle>(style: T): StyleProp<ImageStyle> {
  return style;
}

export const V = {
  row: 'row' as const,
  column: 'column' as const,
  rowReverse: 'row-reverse' as const,
  columnReverse: 'column-reverse' as const,
  flexStart: 'flex-start' as const,
  flexEnd: 'flex-end' as const,
  center: 'center' as const,
  stretch: 'stretch' as const,
  baseline: 'baseline' as const,
  spaceBetween: 'space-between' as const,
  spaceAround: 'space-around' as const,
  spaceEvenly: 'space-evenly' as const,
  visible: 'visible' as const,
  hidden: 'hidden' as const,
  scroll: 'scroll' as const,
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

export function style<T>(obj: T): T {
  return obj;
}