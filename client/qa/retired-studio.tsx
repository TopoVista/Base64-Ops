// Legacy isolated QA entry only: ensures historic local algorithms and UI
// remain tested without exposing the fictional studio in the real app.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import WorkflowStudio from "@/pages/workflow-studio";
import SourceGraph from "@/pages/workflow-studio/source-graph-page";
import SourceCompare from "@/pages/workflow-studio/source-compare-page";
import CiReview from "@/pages/ci-review";
import "@/index.css";
import "@/flight-shell.css";

const NoAuthentication = () => <h1>Authentication is not configured</h1>;
createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={new QueryClient()}><ThemeProvider defaultTheme="light" storageKey="vite-ui-theme"><TooltipProvider><BrowserRouter><Routes>
  <Route path="/" element={<WorkflowStudio/>}/><Route path="/source-graph" element={<SourceGraph/>}/>
  <Route path="/source-graph/compare" element={<SourceCompare/>}/><Route path="/ci-review" element={<CiReview/>}/>
  <Route path="*" element={<NoAuthentication/>}/>
</Routes></BrowserRouter></TooltipProvider></ThemeProvider></QueryClientProvider></StrictMode>);
