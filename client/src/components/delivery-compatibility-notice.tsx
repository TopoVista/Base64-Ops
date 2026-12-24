import { useQuery } from "@tanstack/react-query";
import { getSystemCapabilities } from "@/lib/api";
import { deliveryAvailability, deliveryAvailabilityMessage } from "@/lib/delivery-contract";

export function DeliveryCompatibilityNotice() {
  const query = useQuery({queryKey:["delivery-contract-status"],queryFn:()=>getSystemCapabilities<unknown>(),retry:false,staleTime:0});
  const status = query.isError ? "unavailable" : deliveryAvailability(query.data);
  if (query.isPending) return <p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Checking delivery compatibility. Read-only views remain available.</p>;
  if (status==="enabled") return null;
  return <div role="status" className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/5 px-4 py-2 text-xs">
    <p className="min-w-0 flex-1">{deliveryAvailabilityMessage(status)}</p>
    <button className="min-h-11 rounded border border-border px-3 focus-visible:outline focus-visible:outline-2" type="button" disabled={query.isFetching} onClick={()=>void query.refetch()}>Check again</button>
  </div>;
}
