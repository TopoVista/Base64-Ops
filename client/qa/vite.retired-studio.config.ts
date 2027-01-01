import {defineConfig,mergeConfig} from "vite";
import baseConfig from "../vite.config.ts";
// This replaces the production entry only in the explicitly separate QA build.
export default mergeConfig(baseConfig,defineConfig({plugins:[{name:"retired-studio-qa-entry",transformIndexHtml:{order:"pre",handler:html=>html.replace("/src/main.tsx","/qa/retired-studio.tsx")}}],build:{outDir:"qa-retired-studio",emptyOutDir:true}}));
