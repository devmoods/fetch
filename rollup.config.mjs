import * as fs from 'fs/promises';

import dts from 'rollup-plugin-dts';
import esbuild from 'rollup-plugin-esbuild';

const pkg = JSON.parse(await fs.readFile('./package.json', 'utf-8'));

export default [
  {
    input: './src/index.ts',
    external: Object.keys(pkg.peerDependencies || {}),
    plugins: [esbuild({ minify: true, target: 'es2020' })],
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
