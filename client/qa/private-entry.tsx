// Separate QA-only build of the actual product route tree using fake auth.
import {StrictMode} from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {ThemeProvider} from "@/components/theme-provider";
import {TooltipProvider} from "@/components/ui/tooltip";
import ClerkTokenProvider from "@/components/clerk-token-provider";
import {Toaster} from "@/components/ui/sonner";
import App from "@/App";
import "@/index.css";
import "@/flight-shell.css";
createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={new QueryClient()}><ClerkTokenProvider><ThemeProvider defaultTheme="light" storageKey="vite-ui-theme"><TooltipProvider><App/><Toaster/></TooltipProvider></ThemeProvider></ClerkTokenProvider></QueryClientProvider></StrictMode>);
