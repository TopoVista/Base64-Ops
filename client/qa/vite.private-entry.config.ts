import {defineConfig,mergeConfig} from "vite";
import path from "node:path";
import baseConfig from "../vite.config.ts";
export default mergeConfig(baseConfig,defineConfig({plugins:[{name:"private-entry-qa",transformIndexHtml:{order:"pre",handler:html=>html.replace("/src/main.tsx","/qa/private-entry.tsx")}}],define:{"import.meta.env.VITE_BASE_API_URL":JSON.stringify("/api/")},resolve:{alias:{"@clerk/clerk-react":path.resolve(import.meta.dirname,"private-entry-clerk.tsx")}},build:{outDir:"qa-private-entry",emptyOutDir:true}}));
