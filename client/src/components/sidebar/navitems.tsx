import { PROTECTED_ROUTES } from "@/routes/route";
import { BookOpenIcon, CalendarRange, ClipboardListIcon, CreditCardIcon, PlusIcon, SearchIcon, SirenIcon, GitCompareArrows, Network, History } from "lucide-react";
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarSeparator } from "../ui/sidebar";
import { Link, useLocation } from "react-router-dom";


const navItems = [
  { title: "Repository operation", icon: PlusIcon, href: PROTECTED_ROUTES.NEW },
  { title: "Recovery desk", icon: SirenIcon, href: PROTECTED_ROUTES.INCIDENTS },
  { title: "Release reconciliation", icon: ClipboardListIcon, href: PROTECTED_ROUTES.RELEASE_DESK },
  { title: "CI recurrence (imports)", icon: History, href: PROTECTED_ROUTES.CI_REVIEW },
  { title: "Workflow source review", icon: Network, href: PROTECTED_ROUTES.SOURCE_GRAPH },
  { title: "Compare workflow files", icon: GitCompareArrows, href: PROTECTED_ROUTES.SOURCE_COMPARE },
  { title: "Capacity planning", icon: CalendarRange, href: PROTECTED_ROUTES.PLANNER },
  { title: "How to use Base64", icon: BookOpenIcon, href: PROTECTED_ROUTES.GUIDE },
  { title: "Usage & billing", icon: CreditCardIcon, href: PROTECTED_ROUTES.BILLING },
];



const NavItems = ({onSearchClick}:{onSearchClick:() => void}) => {
  const { pathname } = useLocation();
  return (
    <SidebarGroup  className="flight-nav px-2 pt-2">
      <SidebarGroupContent>
        <SidebarMenu className="space-y-1">
            {navItems.map((item) => (
                <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton tooltip={item.title} isActive={pathname === item.href || (item.href === PROTECTED_ROUTES.INCIDENTS && pathname.startsWith(item.href + "/"))} asChild>
                        <Link to={item.href} aria-current={pathname === item.href || (item.href === PROTECTED_ROUTES.INCIDENTS && pathname.startsWith(item.href + "/")) ? "page" : undefined}>
                        <item.icon />
                        <span>{item.title}</span>
                        </Link>
                    </SidebarMenuButton>
                </SidebarMenuItem>
            ))}
               <SidebarMenuItem>
            <SidebarMenuButton tooltip="Search" onClick={onSearchClick} >
              <SearchIcon />
              <span>Search</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
      <SidebarSeparator className="my-2" />
    </SidebarGroup>
  )
}

export default NavItems
