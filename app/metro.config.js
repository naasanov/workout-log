const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// shared/pure is imported at runtime; only that folder is watched so no server code is bundled.
config.watchFolders = [...(config.watchFolders ?? []), path.resolve(__dirname, '../shared/pure')];
module.exports = config;
