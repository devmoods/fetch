import dts from 'rollup-plugin-dts';
import esbuild from 'rollup-plugin-esbuild';
import pkg from './package.json' assert { type: 'json' };

export default [
  {
    input: './src/index.ts',
    external: Object.keys(pkg.peerDependencies || {}),
    plugins: [esbuild({ minify: true, target: 'es2015' })],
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
    output: {
      file: pkg.types,
      format: 'es',
    },
  },
];
