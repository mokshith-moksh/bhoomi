import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // The shared workspace package ships TypeScript source, so it is compiled into the bundle.
  // Everything else stays an ordinary runtime dependency.
  noExternal: ['@bhoomojini/shared'],
});
