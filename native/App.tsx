import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';
import Root from './app/_layout';

AppRegistry.registerComponent('main', () => Root);

registerRootComponent(Root);