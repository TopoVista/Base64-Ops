import { Navigate, useParams } from "react-router-dom";
import { createElement, lazy } from "react";

// Pages contain editor, diagram, markdown, and Clerk-aware UI. Load every
// route on demand so one surface does not force its tooling into another.
const SignInPage = lazy(() => import("@/pages/auth/sign-in"));
const SignUpPage = lazy(() => import("@/pages/auth/sign-up"));
const SourceGraph = lazy(() => import("@/pages/workflow-studio/source-graph-page"));
const SourceCompare = lazy(() => import("@/pages/workflow-studio/source-compare-page"));
const CiReview = lazy(() => import("@/pages/ci-review"));
const CapacityPlanner = lazy(() => import("@/pages/capacity-planner"));
const ReleaseDesk = lazy(() => import("@/pages/release-desk"));
const HomePage = lazy(() => import("@/pages/home"));
const GuidePage = lazy(() => import("@/pages/guide"));
const BillingPage = lazy(() => import("@/pages/billing"));
const SessionPage = lazy(() => import("@/pages/session"));
const DevRunInspector = lazy(() => import("@/pages/dev/DevRunInspector"));
const RecoveryDesk = lazy(() => import("@/pages/incidents/recovery-desk"));

export const isAuthRoute = (pathname: string): boolean => {
  return Object.values(AUTH_ROUTES).includes(pathname);
};

export const AUTH_ROUTES = {
  SIGN_IN: "/sign-in",
  SIGN_UP: "/sign-up",
};

export const PROTECTED_ROUTES = {
  ROOT: "/",
  NEW: "/new",
  CI_REVIEW: "/ci-review",
  SOURCE_GRAPH: "/source-graph",
  SOURCE_COMPARE: "/source-graph/compare",
  GUIDE: "/guide",
  PLANNER: "/planner",
  RELEASE_DESK: "/release-desk",
  SINGLE_SESSION: "/session/:slugid",
  SESSION_WORKSPACE: "/session/:slugid/:section",
  DEV_RUN_INSPECTOR: "/dev/runs/:runId",
  INCIDENTS: "/incidents",
  INCIDENT_DETAIL: "/incidents/:incidentId",
  BILLING: "/billing",
};

const WorkspaceRedirect = () => createElement(Navigate, { replace: true, to: PROTECTED_ROUTES.NEW });

const SessionRedirect = () => {
  const { slugid } = useParams();
  return createElement(Navigate, { replace: true, to: `/session/${slugid ?? ""}/overview` });
};

export const PUBLIC_ROUTES = {
  LANDING: "/",
  LEGACY: "/legacy",
  CI_REVIEW: "/ci-review",
  SOURCE_GRAPH: "/source-graph",
  SOURCE_COMPARE: "/source-graph/compare",
  DEMO: "/demo",
  GUIDE: "/guide",
};

export const authRouthsPaths = [
  {
    path: AUTH_ROUTES.SIGN_IN,
    element: SignInPage,
  },
  {
    path: AUTH_ROUTES.SIGN_UP,
    element: SignUpPage,
  },
];

export const protectedRoutesPaths = [
  { path: PROTECTED_ROUTES.ROOT, element: WorkspaceRedirect },
  // Retire the public fictional entry and old demos without deleting their code.
  { path: PUBLIC_ROUTES.LEGACY, element: WorkspaceRedirect },
  { path: PUBLIC_ROUTES.DEMO, element: WorkspaceRedirect },
  { path: PROTECTED_ROUTES.CI_REVIEW, element: CiReview },
  { path: PROTECTED_ROUTES.SOURCE_GRAPH, element: SourceGraph },
  { path: PROTECTED_ROUTES.SOURCE_COMPARE, element: SourceCompare },
  { path: PROTECTED_ROUTES.GUIDE, element: GuidePage },
  { path: PROTECTED_ROUTES.PLANNER, element: CapacityPlanner },
  { path: PROTECTED_ROUTES.RELEASE_DESK, element: ReleaseDesk },
  {
    path: PROTECTED_ROUTES.NEW,
    element: HomePage,
  },
  {
    path: PROTECTED_ROUTES.SINGLE_SESSION,
    element: SessionRedirect,
  },
  {
    path: PROTECTED_ROUTES.SESSION_WORKSPACE,
    element: SessionPage,
  },
  {
    path: PROTECTED_ROUTES.DEV_RUN_INSPECTOR,
    element: DevRunInspector,
  },
  {
    path: PROTECTED_ROUTES.INCIDENTS,
    element: RecoveryDesk,
  },
  {
    path: PROTECTED_ROUTES.INCIDENT_DETAIL,
    element: RecoveryDesk,
  },
  {
    path: PROTECTED_ROUTES.BILLING,
    element: BillingPage,
  },
];
