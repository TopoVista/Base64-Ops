import { useState } from "react";
import { Download, GitBranch } from "lucide-react";
import { createPipelineDraft, type AppLocation, type Preset } from "@/lib/pipeline-draft";

export function PipelineDraftPanel({ repoName }: { repoName: string }) {
  const [preset, setPreset] = useState<Preset>("node");
  const [location, setLocation] = useState<AppLocation>("root");
  const [includeBuild, setIncludeBuild] = useState(false);
  const draft = createPipelineDraft(preset, location, includeBuild);
  function download() {
    const url = URL.createObjectURL(new Blob([draft.yaml], { type: "text/yaml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = draft.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return (
    <section aria-labelledby="pipeline-draft-heading" className="m-6 mb-0 rounded-lg border border-border bg-card">
      <header className="border-b border-border px-4 py-4 sm:px-5">
        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><GitBranch aria-hidden="true" className="size-4"/> {repoName}</p>
        <h2 id="pipeline-draft-heading" className="mt-2 text-lg font-semibold tracking-tight">Prepare a build and test pipeline</h2>
        <p className="mt-1 text-sm text-muted-foreground">Choose a stack and application location, inspect the generated GitHub Actions draft, then review it before adding it to the repository. Existing workflows are never overwritten.</p>
      </header>
      <div className="grid gap-5 px-4 py-5 sm:px-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-4">
          <label className="block text-sm font-medium">Application stack
            <select className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3" value={preset} onChange={e=>setPreset(e.target.value as Preset)}>
              <option value="node">Node.js 22 · npm</option><option value="python">Python 3.12 · pytest</option>
            </select>
          </label>
          <label className="block text-sm font-medium">Application directory
            <select className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3" value={location} onChange={e=>setLocation(e.target.value as AppLocation)}>
              <option value="root">Repository root</option><option value="client">client/</option><option value="backend">backend/</option>
            </select>
          </label>
          {preset === "node" && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={includeBuild} onChange={e=>setIncludeBuild(e.target.checked)}/> Include existing npm build script</label>}
          <div><h3 className="text-sm font-semibold">Before using this draft</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-muted-foreground">{draft.requirements.map(item=><li key={item}>{item}</li>)}</ul></div>
          <p className="text-xs leading-5 text-muted-foreground">These requirements are not checked against the repository. Review the existing CI files, action versions and team requirements. No deploy, secret or external integration is configured.</p>
          <button type="button" onClick={download} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><Download aria-hidden="true" className="size-4"/> Download YAML draft</button>
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Pipeline stages</h3>
          <ol className="my-3 flex flex-wrap gap-2" aria-label="Planned stages">{draft.stages.map((step,i)=><li key={step} className="rounded border border-border px-2 py-1 text-xs"><span className="mr-1 font-mono text-muted-foreground">{i+1}</span>{step}</li>)}</ol>
          <div className="rounded-md border border-border bg-background"><div className="border-b border-border px-3 py-2 text-xs font-medium">Proposed file · not installed</div><pre className="max-h-[420px] overflow-auto p-3 text-xs leading-5"><code>{draft.yaml}</code></pre></div>
          <p aria-live="polite" className="mt-2 text-xs text-muted-foreground">{draft.stages.length} planned stages · runs only on pull requests · read-only repository permission.</p>
        </div>
      </div>
    </section>
  );
}
