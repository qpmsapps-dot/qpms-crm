// Dev-only test server. Never load .env files, credentials or production URLs.
import {build,preview} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import os from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const outDir=resolve(os.tmpdir(),'qpms-manual-km-pr138-ui-'+Date.now());
const config={configFile:false,envFile:false,envPrefix:'MANUAL_KM_TEST_UNUSED_',
  plugins:[react(),tailwindcss()],cacheDir:resolve(os.tmpdir(),'qpms-manual-km-pr138-vite-cache'),
  define:{'import.meta.env.VITE_SUPABASE_URL':JSON.stringify('http://127.0.0.1:4999'),
    'import.meta.env.VITE_SUPABASE_ANON_KEY':JSON.stringify('synthetic-local-only-key'),
    'import.meta.env.VITE_API_URL':JSON.stringify('http://127.0.0.1:4999'),
    'import.meta.env.VITE_GOOGLE_MAPS_API_KEY':JSON.stringify('')},
  build:{outDir,emptyOutDir:false,rollupOptions:{input:fileURLToPath(new URL('./fixtures/manual-km.html',import.meta.url))}},
  preview:{host:'127.0.0.1',port:4199,strictPort:true,cors:false}};
await build(config);
await preview(config);
