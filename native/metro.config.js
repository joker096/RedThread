const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

config.resolver.sourceExts.push('mjs', 'tsx', 'ts', 'jsx', 'js', 'json');
config.resolver.alias = {
  '@': path.resolve(__dirname, 'src'),
  '@vow/shared': path.resolve(__dirname, '../shared/src'),
};

config.transformer.getTransformOptions = async () => ({
  transform: {
    experimentalImportSupport: false,
    inlineRequires: true,
  },
});

config.watchFolders = [
  path.resolve(__dirname, '../shared'),
];

module.exports = config;