"""Run against isolated Vite on loopback. Input is the sanitized API probe stdout."""
import json
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

responses=[json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines() if line.startswith("{")]
base="http://127.0.0.1:5278"
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=sys.argv[2],headless=True)
    print("Chromium",browser.version)
    page=browser.new_page()
    page.set_default_timeout(6000)
    page.route("**/*",lambda route:route.continue_() if route.request.url.startswith(base+"/") and "/api/" not in route.request.url else route.abort())
    page.on("pageerror",lambda exc:print("UI error",exc.name))
    page.add_init_script("""const original=window.fetch;
    window.calls=0;
    window.fetch=async (url,opts)=>{
      if(!String(url).includes('/api/'))return original(url,opts);
      if(!String(url).endsWith('/code/infrastructure')||opts.method!=='POST') throw Error('other route');
      const req=JSON.parse(opts.body);
      window.calls++;
      const response=JSON.stringify(req.sha?window.payload.body:window.payload.head);
      if(req.sha && window.delay){
        window.delay=false;
        await new Promise((resolve,reject)=>{window.finish=()=>{window.finish=null;resolve()};window.fail=()=>{window.finish=null;reject(Error())}});
      }
      return new Response(response,{status:200,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})
    };""")
    page.goto(base+"/qa/infrastructure.html")
    page.wait_for_function("typeof window.mountLocal==='function'")
    def mount(data):
        page.evaluate("d=>{window.payload=d;window.mountLocal(d.head)}",data)
    btn=page.get_by_role("button",name="Infrastructure",exact=True)
    panel=page.get_by_role("region",name="Infrastructure")
    def load(data):
        mount(data)
        btn.click()
    for i,(width,height,mode) in enumerate([(1280,820,"desktop"),(390,844,"mobile")]):
        page.set_viewport_size(dict(width=width,height=height))
        d=responses[i]
        load(d)
        page.get_by_text("File identity").wait_for()
        page.get_by_text("File identity").click()
        text=panel.inner_text()
        f=d["body"]["files"][0]
        assert all(x in text for x in (d["head"]["repository"],d["head"]["headSha"],f["sha256"],f["blobSha"],"Runtime state is unknown"))
        assert all(e["prerequisite"] in text and "line "+str(e["line"]) in text for e in f["dependencies"])
        if f["dependencies"]:
            edge=f["dependencies"][0]
            panel.get_by_title(edge["consumer"],exact=True).click()
            assert edge["prerequisite"] in panel.get_by_role("complementary",name="Selected service details").inner_text()

        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.screenshot(path="Infra-"+mode+".png",full_page=True)
        print("PASS",width,height,d["head"]["repository"],"scope, citations, file identity, no overflow")
    d=responses[0]
    for files,msg in [([],"No supported root"),([dict(path="compose.yaml",status="unsupported")],"Unsupported declaration")]:
        load(dict(d,body=dict(d["body"],files=files)))
        page.get_by_text(msg).wait_for()
        print("PASS",msg)
    for field in ["accountId","sessionOwnerId","slugId","sessionId","branch","headSha","repository","runtime","files"]:
        load(dict(d,body={**d["body"],field:"invalid"}))
        panel.get_by_role("alert").wait_for()
        print("PASS mismatch",field)
    for field in ["path","sha256","blobSha","dependencies","services"]:
        changed={**d["body"]["files"][0],field:"bad"}
        load(dict(d,body=dict(d["body"],files=[changed])))
        panel.get_by_role("alert").wait_for()
        print("PASS malformed file",field)
    page.evaluate("d=>window.mountLocal(d.head,'wrong')",d)
    count=page.evaluate("window.calls")
    btn.click()
    page.get_by_role("alert").wait_for()
    assert page.evaluate("window.calls")==count
    print("PASS wrong token subject before request")
    for field in ["accountId","sessionOwnerId","slugId","sessionId","branch","repository","revision","file","view","late error"]:
        page.evaluate("window.delay=true")
        load(d)
        page.wait_for_function("!!window.finish")
        if field=="view":
            page.get_by_role("button",name="Load repository workflows").click()
        elif field=="file":
            load(dict(d,body=dict(d["body"],files=[dict(path="compose.yaml",status="unsupported")])))
            page.get_by_text("Unsupported declaration").wait_for()
        elif field in ("revision","late error"):
            head=dict(d["head"],headSha="a"*40)
            load(dict(head=head,body=dict(head,files=[])))
            page.get_by_text("No supported root").wait_for()
        else:
            mount(dict(d,head={**d["head"],field:"new/repo" if field=="repository" else "other"}))
            panel.wait_for(state="detached")
        page.evaluate("window.fail()" if field=="late error" else "window.finish()")
        page.wait_for_timeout(80)
        assert not page.get_by_text("File identity").count()
        if field in ("revision","late error"):
            assert page.get_by_text("No supported root").count()
        print("PASS delayed",field)
    # Change only the NanoPass graph. Preserve scope, pin, hashes and line citations.
    failures=[]
    for kind in ["self-loop","two-node"]:
        bad=json.loads(json.dumps(responses[1]))
        graph=bad["body"]["files"][0]
        if kind=="self-loop":
            graph["dependencies"][0]["prerequisite"]="web"
        else:
            graph["services"][0]["dependsOn"]=True
            graph["dependencies"].append(dict(consumer="compiler",prerequisite="web",line=4,condition="implicit"))
        page.reload()
        page.wait_for_function("typeof window.mountLocal==='function'")
        for phase in ["initial","refresh"]:
            if phase=="refresh":
                load(responses[1])
                panel.get_by_text("File identity").wait_for()
                assert "Depends on compiler" in panel.inner_text()
                page.evaluate("window.delay=true")
                page.evaluate("d=>{window.payload=d}",bad)
                btn.click()
            else:
                load(bad)
            if phase=="refresh":
                page.wait_for_function("!!window.finish")
                assert panel.locator("article").count()==0
                page.evaluate("window.finish()")
            panel.locator('[role="alert"],article').first.wait_for()
            if phase=="refresh":
                page.screenshot(path="Infra-"+kind+".png",full_page=True)
            if panel.locator("article").count():
                text=panel.inner_text()
                assert "Depends on web" in text and (kind=="self-loop" or "Depends on compiler" in text)
                failures.append((kind,phase))
                print("FAIL",kind,phase,"cycle displayed")
            else:
                assert "Could not verify this revision" in panel.get_by_role("alert").inner_text()
                assert not panel.get_by_text("File identity").count()
                print("PASS",kind,phase,"verification alert, no graph")
    assert not failures,failures
    browser.close()
