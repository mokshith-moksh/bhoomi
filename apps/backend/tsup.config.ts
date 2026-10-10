import { defineConfig } from 'tsup';

export default defineConfig({
  // server.ts is the long-running server (Render, Docker); vercel.ts is the Vercel function entry.
  entry: ['src/server.ts', 'src/vercel.ts'],
  splitting: false,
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
