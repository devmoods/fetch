const plugins = [];

if (process.env.NODE_ENV === 'test') {
  plugins.push('@babel/plugin-transform-runtime');
}

module.exports = {
  presets: ['@babel/preset-env', '@babel/preset-typescript'],
  plugins,
};
