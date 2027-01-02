import {useId,useState} from "react";
import {Minus,Plus,Maximize2} from "lucide-react";

export type CanvasNode={id:string;line:number;detail:string};
export type CanvasEdge={from:string;to:string};
type Props={nodes:CanvasNode[];layers:string[][];edges:CanvasEdge[];selected:string;onSelect:(id:string)=>void;label:string;nodeLabel:string;layerLabels?:string[];help?:string};

export function DependencyCanvas({nodes,layers,edges,selected,onSelect,label,nodeLabel,layerLabels,help}:Props){
 const marker=useId().replace(/:/g,""),[zoom,setZoom]=useState(1);
 const nodeWidth=176,nodeHeight=74,dx=224,dy=104,x0=24,y0=46;
 const width=Math.max(1,layers.length)*dx+12,height=Math.max(1,...layers.map(x=>x.length))*dy+56;
 const pos=new Map(layers.flatMap((layer,i)=>layer.map((id,j)=>[id,{x:x0+i*dx,y:y0+j*dy}] as const)));
 const nearby=new Set(edges.flatMap(e=>e.from===selected?[e.to]:e.to===selected?[e.from]:[]));
 return <div className="min-w-0 overflow-hidden rounded-lg border border-[#405775] bg-[#0b1424] text-slate-100">
  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#31445e] px-3 py-2">
   <p className="text-xs font-medium text-slate-200">{nodes.length} {nodeLabel} · {edges.length} edges <span className="text-slate-400">· declared only</span></p>
   <div className="flex items-center gap-1" aria-label="Canvas zoom">
    <button type="button" onClick={()=>setZoom(z=>Math.max(.65,Math.round((z-.15)*100)/100))} disabled={zoom<=.65} aria-label="Zoom out" className="min-h-9 rounded border border-[#405775] px-2 hover:bg-[#223651] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-300"><Minus size={16}/></button>
    <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(zoom*100)}%</span>
    <button type="button" onClick={()=>setZoom(z=>Math.min(1.45,Math.round((z+.15)*100)/100))} disabled={zoom>=1.45} aria-label="Zoom in" className="min-h-9 rounded border border-[#405775] px-2 hover:bg-[#223651] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-300"><Plus size={16}/></button>
    <button type="button" onClick={()=>setZoom(1)} aria-label="Reset zoom" className="min-h-9 rounded border border-[#405775] px-2 hover:bg-[#223651] focus-visible:outline-2 focus-visible:outline-sky-300"><Maximize2 size={14}/></button>
   </div>
  </div>
  <div tabIndex={0} aria-label={label} className="max-h-[32rem] min-h-44 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-sky-300" style={{backgroundImage:"radial-gradient(#26384f 1px, transparent 1px)",backgroundSize:"18px 18px"}}>
   <div className="relative" style={{width:Math.ceil(width*zoom),height:Math.ceil(height*zoom)}}>
    <div className="absolute origin-top-left" style={{width,height,transform:`scale(${zoom})`}}>
     {layers.map((_,i)=><span key={i} className="absolute top-4 text-xs font-medium text-slate-400" style={{left:x0+i*dx}}>{layerLabels?.[i]??`Stage ${i+1}`}</span>)}
     <svg aria-hidden="true" className="pointer-events-none absolute inset-0" width={width} height={height}>
      <defs><marker id={marker} orient="auto" markerWidth="7" markerHeight="7" refX="5" refY="3"><path d="M0 0L6 3L0 6Z" fill="#91b4e2"/></marker></defs>
      {edges.map(({from,to})=>{const a=pos.get(from)!,b=pos.get(to)!;const highlight=selected===from||selected===to;return <path key={JSON.stringify([from,to])} d={`M ${a.x+nodeWidth} ${a.y+nodeHeight/2} C ${a.x+dx-12} ${a.y+nodeHeight/2}, ${b.x-18} ${b.y+nodeHeight/2}, ${b.x-4} ${b.y+nodeHeight/2}`} fill="none" stroke={highlight?"#9cc8ff":"#607998"} strokeWidth={highlight?2.5:1.5} markerEnd={`url(#${marker})`}/>})}
     </svg>
     {nodes.map(node=>{const p=pos.get(node.id)!;return <button key={node.id} type="button" aria-pressed={selected===node.id} title={node.id} style={{left:p.x,top:p.y,width:nodeWidth,height:nodeHeight}} onClick={()=>onSelect(node.id)} className={`absolute flex flex-col justify-center rounded-md border px-3 text-left text-xs focus-visible:outline-2 focus-visible:outline-sky-300 ${selected===node.id?"border-sky-300 bg-[#223651] text-white":nearby.has(node.id)?"border-[#7697bd] bg-[#15233a] text-slate-100":"border-[#405775] bg-[#15233a] text-slate-100"}`}>
      <span className="w-full truncate font-semibold">{node.id}</span><span className="mt-1 text-slate-300">Source line {node.line}</span><span className="w-full truncate text-slate-300">{node.detail}</span></button>})}
    </div>
   </div>
  </div>
  <p className="border-t border-[#31445e] px-3 py-2 text-xs text-slate-300">{help??"Select a node to inspect incoming and outgoing dependencies. Scroll to explore larger graphs."}</p>
 </div>;
}
