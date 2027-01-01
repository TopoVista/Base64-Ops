import AppSidebar from "@/components/sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Outlet, useLocation, Link } from "react-router-dom";
import { lazy, Suspense } from "react";

// The guide's rich Markdown renderer is useful only after the user opens it.
const ProductGuide = lazy(() => import("@/components/product-guide"));

const AppLayout = () => {
  const {pathname}=useLocation();
  const area=pathname==="/source-graph/compare"?"Compare workflow files":pathname==="/source-graph"?"Workflow source review":pathname==="/ci-review"?"CI recurrence review":pathname==="/guide"?"Workspace guide":pathname.startsWith("/incidents")?"Recovery desk":pathname.startsWith("/planner")?"Capacity planning":pathname.startsWith("/release-desk")?"Release reconciliation":pathname.startsWith("/session")?"Repository investigation":pathname.startsWith("/billing")?"Usage & billing":"Repository operation";
  const utilityRoute=pathname==="/source-graph"||pathname==="/source-graph/compare"||pathname==="/ci-review"||pathname==="/guide";
  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "15rem",
          "--sidebar-width-mobile": "min(18rem, 90vw)",
        } as React.CSSProperties
      }
    >
      <AppSidebar />
      <SidebarInset className="app-shell h-full overflow-hidden bg-background text-foreground">
        <header className="flight-shell-bar"><div><SidebarTrigger aria-label="Toggle navigation" /><span className="flight-shell-home">Workspace</span><span aria-hidden="true">/</span><strong>{area}</strong></div>{pathname!=="/new"&&<Link to="/new" className="flight-shell-link">New operation <span aria-hidden="true">↗</span></Link>}</header><div className={"flight-route min-h-0 flex-1 "+(utilityRoute?"overflow-y-auto overflow-x-hidden":"overflow-hidden")}><Outlet context={{privateWorkspace:true}} /></div>
      </SidebarInset>
      <Suspense fallback={null}>
        <ProductGuide />
      </Suspense>
    </SidebarProvider>
  );
};

export default AppLayout;
