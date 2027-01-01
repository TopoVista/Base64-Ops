import { PROTECTED_ROUTES } from "@/routes/route";
import { BookOpenIcon, CalendarRange, ClipboardListIcon, CreditCardIcon, PlusIcon, SearchIcon, SirenIcon, GitCompareArrows, Network, History } from "lucide-react";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarSeparator } from "../ui/sidebar";
import { Link, useLocation } from "react-router-dom";


const operations = [
  { title: "Open repositories", icon: PlusIcon, href: PROTECTED_ROUTES.NEW },
  { title: "Recovery desk", icon: SirenIcon, href: PROTECTED_ROUTES.INCIDENTS },
 ];
const utilities = [
  { title: "Release reconciliation", icon: ClipboardListIcon, href: PROTECTED_ROUTES.RELEASE_DESK },
  { title: "CI history import", icon: History, href: PROTECTED_ROUTES.CI_REVIEW },
  { title: "Local workflow file", icon: Network, href: PROTECTED_ROUTES.SOURCE_GRAPH },
  { title: "Local file comparison", icon: GitCompareArrows, href: PROTECTED_ROUTES.SOURCE_COMPARE },
  { title: "Capacity planner", icon: CalendarRange, href: PROTECTED_ROUTES.PLANNER },
 ];
const account = [
  { title: "How to use Base64", icon: BookOpenIcon, href: PROTECTED_ROUTES.GUIDE },
  { title: "Usage & billing", icon: CreditCardIcon, href: PROTECTED_ROUTES.BILLING },
];



const NavItems = ({onSearchClick,primary}:{onSearchClick:() => void;primary:boolean}) => {
  const { pathname } = useLocation();
  const active = (href:string) => pathname === href || (href === PROTECTED_ROUTES.INCIDENTS && pathname.startsWith(href + "/"));
  const groups = [
    { title: "Operations", items: operations },
    { title: "Local review utilities", items: utilities },
    { title: "Account & help", items: account },
  ];
  return (
    <>
      {groups.filter(group=>primary === (group.title==="Operations")).map(group => <SidebarGroup key={group.title} className="flight-nav px-2 py-1">
        <SidebarGroupLabel className="text-sidebar-foreground/60 px-2">{group.title}</SidebarGroupLabel>
        <SidebarGroupContent><SidebarMenu className="space-y-1">
          {group.items.map(item => <SidebarMenuItem key={item.href}>
            <SidebarMenuButton tooltip={item.title} isActive={active(item.href)} asChild>
              <Link to={item.href} aria-current={active(item.href) ? "page" : undefined}>
                <item.icon aria-hidden="true"/><span>{item.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>)}
          {group.title === "Operations" && <SidebarMenuItem><SidebarMenuButton tooltip="Search" onClick={onSearchClick}>
            <SearchIcon aria-hidden="true"/><span>Search repositories</span>
          </SidebarMenuButton></SidebarMenuItem>}
        </SidebarMenu></SidebarGroupContent>
      </SidebarGroup>)}
      <SidebarSeparator className="my-2"/>
    </>
  );
};
export default NavItems;
