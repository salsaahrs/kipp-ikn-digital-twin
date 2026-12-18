import { defineConfig } from 'vite';
import cesium from 'vite-plugin-cesium';

export default defineConfig({
  base: '/kipp-ikn-digital-twin/',
  plugins: [cesium()],
});