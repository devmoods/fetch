import * as fs from 'fs/promises';

import dts from 'rollup-plugin-dts';
import esbuild from 'rollup-plugin-esbuild';

const pkg = JSON.parse(await fs.readFile('./package.json', 'utf-8'));

// Never bundle a dependency, also not a subpath. The app installs them.
const dependencies = Object.keys({
  ...pkg.dependencies,
  ...pkg.peerDependencies,
});
const external = (id) =>
  dependencies.some((name) => id === name || id.startsWith(`${name}/`));

export default [
  {
    input: './src/index.ts',
    external,
    // No minify: the app's bundler minifies, and readable code gives
    // readable stack traces.
    plugins: [esbuild({ target: 'es2020' })],
    output: [
      {
        file: pkg.main,
        format: 'cjs',
      },
      {
        file: pkg.module,
        format: 'es',
      },
    ],
  },
  {
    input: 'src/index.ts',
    plugins: [dts()],
    output: [
      {
        file: pkg.exports['.'].import.types,
        format: 'es',
      },
      {
        file: pkg.exports['.'].require.types,
        format: 'es',
      },
    ],
  },
];
