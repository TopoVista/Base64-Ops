import { defineConfig, mergeConfig } from 'vite';
import path from 'node:path';
import baseConfig from '../vite.config.ts';
// Deliberately separate synthetic test build; never a production entry.
export default mergeConfig(baseConfig, defineConfig({build:{outDir:'qa-build-local',emptyOutDir:true,rollupOptions:{input:[path.resolve(import.meta.dirname,'recovery.html'),path.resolve(import.meta.dirname,'index-outcome.html'),path.resolve(import.meta.dirname,'graph-snapshot.html'),path.resolve(import.meta.dirname,'release-desk.html'),path.resolve(import.meta.dirname,'overview.html')]}}}));
