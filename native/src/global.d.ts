import 'react-native';

declare module 'react-native' {
  interface ViewStyle {
    flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
    alignItems?: 'flex-start' | 'flex-end' | 'center' | 'stretch' | 'baseline';
    justifyContent?: 'flex-start' | 'flex-end' | 'center' | 'space-between' | 'space-around' | 'space-evenly';
    overflow?: 'visible' | 'hidden' | 'scroll';
  }

  interface TextStyle {
    fontWeight?: 'normal' | 'bold' | '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900';
  }
}

declare global {
  namespace JSX {
    interface IntrinsicAttributes {
      style?: any;
    }
  }
}