// Separate QA-only build of the actual product route tree using fake auth.
import {StrictMode} from "react";
import {createRoot} from "react-dom/client";
import {ThemeProvider} from "@/components/theme-provider";
import {TooltipProvider} from "@/components/ui/tooltip";
import {Toaster} from "@/components/ui/sonner";
import App from "@/App";
import "@/index.css";
import "@/flight-shell.css";
createRoot(document.getElementById("root")!).render(<StrictMode><ThemeProvider defaultTheme="light" storageKey="vite-ui-theme"><TooltipProvider><App/><Toaster/></TooltipProvider></ThemeProvider></StrictMode>);
