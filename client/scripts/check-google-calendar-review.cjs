const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const html = fs.readFileSync(path.resolve(__dirname, "../public/incident-calendar-callback.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
let result;
const location = { pathname: "/incident-calendar-callback.html",
  get search() { throw Error("callback query read"); },
  get hash() { throw Error("callback fragment read"); } };
vm.runInNewContext(script, { location, history: { replaceState(...args) { result = args; } } });
assert.deepEqual(result, [null, "", location.pathname]);
assert.ok(html.includes("No Google authorization was completed"));
assert.ok(!/<script[^>]+src=|<iframe|<form|<img/i.test(html));
assert.ok(!/\b(fetch|XMLHttpRequest|postMessage|localStorage|sessionStorage)\b/.test(script));
const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../vercel.json"), "utf8"));
assert.ok(config.headers.find(x => x.source === location.pathname).headers.find(x => x.key === "Cache-Control" && x.value === "no-store"));
console.log("Callback inert, no URL query/fragment read, path sanitized; no provider requests or storage.");
