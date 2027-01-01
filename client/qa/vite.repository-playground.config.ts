import { defineConfig, mergeConfig } from "vite";
import path from "node:path";
import baseConfig from "../vite.config.ts";
export default mergeConfig(baseConfig,defineConfig({build:{outDir:"qa-build-repo",emptyOutDir:true,rollupOptions:{input:[path.resolve(import.meta.dirname,"repository-playground.html")]}}}));
