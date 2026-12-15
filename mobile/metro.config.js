const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders.push(path.resolve(__dirname, '../client/src'));

config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Shared client hooks must use the same React instance as React Native.
  if (moduleName === 'react') {
    context = {
      ...context,
      originModulePath: path.join(__dirname, 'index.ts'),
    };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
