const plugins = [];

plugins.push('@babel/plugin-transform-runtime');

module.exports = {
  presets: ['@babel/preset-env', '@babel/preset-typescript'],
  plugins,
};
