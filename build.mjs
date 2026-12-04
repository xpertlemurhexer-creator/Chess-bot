// Builds the static site into dist/ — no server-side code needed.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/engine', { recursive: true });
mkdirSync('dist/css', { recursive: true });
cpSync('public', 'dist', { recursive: true });
for (const f of ['chessground.base.css', 'chessground.brown.css', 'chessground.cburnett.css'])
  copyFileSync(`node_modules/@lichess-org/chessground/assets/${f}`, `dist/css/${f}`);
for (const f of ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'])
  copyFileSync(`node_modules/stockfish/bin/${f}`, `dist/engine/${f}`);
copyFileSync('node_modules/stockfish/Copying.txt', 'dist/engine/STOCKFISH-LICENSE.txt');
copyFileSync('serve.mjs', 'dist/serve.mjs');

await esbuild.build({
  entryPoints: { main: 'src/main.js', 'llm-worker': 'src/llm-worker.js' },
  outdir: 'dist/js',
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  sourcemap: false,
  target: ['es2022'],
  legalComments: 'none',
  logLevel: 'info',
});
