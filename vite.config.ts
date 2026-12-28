import { defineConfig, type Plugin } from 'vite';
import path from 'path';
import fs from 'fs';

function serveRootAssets(): Plugin {
  return {
    name: 'serve-root-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next();
        const pathname = req.url.split('?')[0];
        if (pathname.startsWith('/assets/')) {
          const filePath = path.resolve(__dirname, '.' + pathname);
          if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const ext = path.extname(filePath).toLowerCase();
            const mimeMap: Record<string, string> = {
              '.glb': 'model/gltf-binary',
              '.gltf': 'model/gltf+json',
              '.png': 'image/png',
              '.jpg': 'image/jpeg',
              '.mp3': 'audio/mpeg',
              '.wav': 'audio/wav',
              '.ttf': 'font/ttf',
              '.woff': 'font/woff',
              '.woff2': 'font/woff2',
            };
            if (mimeMap[ext]) {
              res.setHeader('Content-Type', mimeMap[ext]);
            }
            res.setHeader('Cache-Control', 'no-cache');
            fs.createReadStream(filePath).pipe(res);
            return;
          }
        }
        next();
      });
    },
    closeBundle() {
      const srcAssets = path.resolve(__dirname, 'assets');
      const destAssets = path.resolve(__dirname, 'dist/assets');
      if (fs.existsSync(srcAssets)) {
        fs.mkdirSync(path.dirname(destAssets), { recursive: true });
        fs.cpSync(srcAssets, destAssets, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [serveRootAssets()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: 'all',
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: 'all',
  },
  resolve: {
    alias: {
      '@pillowfort/web-kit/audio': path.resolve(__dirname, 'src/pillowfort/audio.ts'),
      '@pillowfort/web-kit/platform': path.resolve(__dirname, 'src/pillowfort/platform.ts'),
    },
  },
});
