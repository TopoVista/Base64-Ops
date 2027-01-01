import { Navigate, Outlet, useLocation } from "react-router-dom";
import { isAuthRoute } from "./route";
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ClerkTokenProvider, { useClerkApiToken } from "@/components/clerk-token-provider";
import { useAuth } from "@clerk/clerk-react";
import Logo from "@/components/logo";
import { Spinner } from "@/components/ui/spinner";
import { getPostAuthRedirect, postAuthRedirectQuery } from "@/lib/auth-redirect";

type RouteGuardProps = {
  requireAuth: boolean;
};

const AuthenticatedOutlet = () => {
  const { isReady, hasToken } = useClerkApiToken();
  if (!isReady) return <div className="grid min-h-screen place-items-center text-sm text-muted-foreground" role="status">Preparing private workspace…</div>;
  if (!hasToken) return <main className="grid min-h-screen place-items-center p-6"><div><h1 className="text-lg font-semibold">Private workspace authentication unavailable</h1><p className="mt-2 text-sm text-muted-foreground">Reload to refresh your sign-in session.</p><button type="button" className="mt-4 underline" onClick={() => window.location.reload()}>Reload</button></div></main>;
  return <Outlet />;
};

// The boundary is remounted synchronously on either owner OR Clerk session
// transition. Slug-only queries and mutation state cannot survive across it.
const PrivateWorkspaceBoundary = () => {
  const [client] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        refetchInterval: (query) => query.queryKey[0] === "session" ? 60_000 : false,
        refetchIntervalInBackground: false,
      },
    },
  }));
  useEffect(() => () => { void client.cancelQueries(); client.clear(); }, [client]);
  return <QueryClientProvider client={client}><ClerkTokenProvider><AuthenticatedOutlet /></ClerkTokenProvider></QueryClientProvider>;
};

// Sign-in health checks have their own non-private, short-lived cache.
const AuthEntryBoundary = () => {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}><Outlet /></QueryClientProvider>;
};

const RouteGuard = ({ requireAuth }: RouteGuardProps) => {
  const location = useLocation();
  const { isLoaded, isSignedIn, userId, sessionId } = useAuth();
  const _isAuthRoute = isAuthRoute(location.pathname);

  // Show loading spinner on protected routes while Clerk initialises
  if (!isLoaded && !_isAuthRoute) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3">
        <Logo />
        <Spinner className="size-8" />
      </div>
    );
  }

  if (requireAuth && !isSignedIn) {
    const destination = getPostAuthRedirect({ search: "", state: { from: location } });
    return <Navigate to={"/sign-in" + postAuthRedirectQuery(destination)} replace />;

  }

  if (!requireAuth && isSignedIn) {
    return <Navigate to={getPostAuthRedirect(location)} replace />;
  }

  if (requireAuth) {
    if (!userId || !sessionId) return <div className="grid min-h-screen place-items-center text-sm text-muted-foreground" role="status">Preparing private workspace…</div>;
    return <PrivateWorkspaceBoundary key={JSON.stringify([userId, sessionId])} />;
  }
  return <AuthEntryBoundary />;
};

export default RouteGuard;
