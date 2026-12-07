import tailwindcss from '@tailwindcss/vite';
import { devtools } from '@tanstack/devtools-vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 3000,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    devtools(),
    tailwindcss(),
    tanstackStart({
      // SPA mode: no server rendering. The build prerenders a single HTML
      // shell (dist/client/index.html) and the router takes over in the
      // browser, so the output can be served by any static host.
      spa: {
        enabled: true,
        prerender: { outputPath: '/index' },
      },
      router: {
        // File-based routes live in src/pages. Each page owns a folder; its
        // page-only code goes in `components`, `hooks` or `lib` subfolders,
        // which the route generator skips.
        routesDirectory: 'pages',
        routeFileIgnorePattern: '^(components|hooks|lib)$',
        generatedRouteTree: 'generated/routeTree.gen.ts',
      },
    }),
    viteReact(),
  ],
});
