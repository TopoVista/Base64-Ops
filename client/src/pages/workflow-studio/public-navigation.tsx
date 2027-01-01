import {Link,useLocation,useOutletContext} from "react-router-dom";
import {Workflow} from "lucide-react";
import {postAuthRedirectQuery} from "@/lib/auth-redirect";
import "./public-navigation.css";

const localLinks=[
  {label:"Compare revisions",to:"/source-graph/compare"},
  {label:"Source graph",to:"/source-graph"},
  {label:"Local simulator",to:"/#local-simulator"},
] as const;
const workspaceLinks=[
  {label:"Recurrence",to:"/ci-review",requiresAuth:false},
  {label:"Capacity planning",to:"/planner",requiresAuth:true},
  {label:"Private workspace",to:"/new",requiresAuth:true},
  {label:"Recovery desk",to:"/incidents",requiresAuth:true},
] as const;

export function PublicNavigation(){
  const location=useLocation();
  const context=useOutletContext<{privateWorkspace?:boolean}|undefined>();
  if(context?.privateWorkspace)return null;
  const current=(to:string)=>to==="/#local-simulator"
    ?location.pathname==="/"&&location.hash==="#local-simulator"?"location":undefined
    :location.pathname===to?"page":undefined;
  return <header className="bp-nav">
    <div className="bp-nav-inner">
      <Link className="bp-brand" to="/" aria-label="Base64 Ops home"
        aria-current={location.pathname==="/"&&!location.hash?"page":undefined}>
        <span className="bp-brand-mark"><Workflow size={20} aria-hidden="true"/></span>
        <span>base64<span className="bp-brand-ops">/ops</span></span>
      </Link>
      <nav className="bp-local" aria-label="Public workflow tools">
        {localLinks.map(link=><Link key={link.to} to={link.to} aria-current={current(link.to)}>{link.label}</Link>)}
      </nav>
      <nav className="bp-workspace" aria-label="Workspace links">
        {workspaceLinks.map(link=><Link key={link.to} to={link.requiresAuth?`/sign-in${postAuthRedirectQuery(link.to)}`:link.to} reloadDocument={link.requiresAuth} aria-current={current(link.to)}>{link.label}</Link>)}
      </nav>
    </div>
  </header>;
}
