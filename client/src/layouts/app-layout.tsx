import AppSidebar from "@/components/sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Outlet } from "react-router-dom";
import { lazy, Suspense } from "react";

// The guide's rich Markdown renderer is useful only after the user opens it.
const ProductGuide = lazy(() => import("@/components/product-guide"));

const AppLayout = () => {
  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "16rem",
          "--sidebar-width-mobile": "min(18rem, 90vw)",
        } as React.CSSProperties
      }
    >
      <AppSidebar />
      <SidebarInset className="app-shell h-full overflow-hidden bg-background text-foreground">
        <div className="review-mobile-nav md:hidden"><SidebarTrigger aria-label="Open navigation" /><span>Base64 Ops</span></div><div className="min-h-0 flex-1 overflow-hidden"><Outlet /></div>
      </SidebarInset>
      <Suspense fallback={null}>
        <ProductGuide />
      </Suspense>
    </SidebarProvider>
  );
};

export default AppLayout;
