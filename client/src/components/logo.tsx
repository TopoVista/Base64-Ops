import { Link } from "react-router-dom";
import { BrandMark } from "./brand-mark";
import { cn } from "@/lib/utils";

const Logo = ({ className, showText = true }: { className?: string; showText?: boolean }) => (
  <Link to="/" aria-label="Base64 Ops home" className={cn("inline-flex items-center gap-2 font-semibold text-foreground", className)}>
    <BrandMark className="size-7 shrink-0 text-primary" />
    {showText && <span className="text-base">Base64 Ops</span>}
  </Link>
);

export default Logo;
