import commonjs from '@rollup/plugin-commonjs';
import resolve from '@rollup/plugin-node-resolve';
import babel from 'rollup-plugin-babel';
import { terser } from 'rollup-plugin-terser';
import pkg from './package.json';

const extensions = ['.ts'];

const isProduction = process.env.NODE_ENV === 'production';

export default {
  input: './src/fetch.ts',
  external: Object.keys(pkg.peerDependencies || {}),
  plugins: [
    resolve({
      extensions,
      preferBuiltins: true,
    }),
    commonjs(),
    babel({
      extensions,
      include: ['src/**/*'],
      runtimeHelpers: true,
    }),
    isProduction && terser(),
  ],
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
};
