const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const ts = require("typescript");
const source = fs.readFileSync(path.resolve(__dirname,"../src/pages/incidents/google-preview-contract.ts"),"utf8");
const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}});
const mod = {exports:{}};
new Function("module","exports",js.outputText)(mod,mod.exports);
const {checkedGooglePreview} = mod.exports;
const expected = {accountId:"owner",incidentId:"synthetic",planHash:"a".repeat(64),
 startUtc:"2026-12-28T12:00:00+00:00",endUtc:"2026-12-28T12:30:00+00:00"};
const good = {...expected,previewHash:"b".repeat(64),provider:"google_calendar",state:"review_only",
 externalWrites:false,authorizationAvailable:false,scopeGranted:false,
 requiredScope:"https://www.googleapis.com/auth/calendar.events",reservationCreated:false,providerReceipt:null,
 eventPreview:{summary:"Base64 Ops incident follow-up",startUtc:expected.startUtc,endUtc:expected.endUtc,
 status:"provider_assigned",calendarTarget:"primary",availability:"free",notifications:"none",
 defaultReminders:false,conference:false,visibility:"private",attendees:[]}};
assert.equal(checkedGooglePreview(good,expected),good);
for (const change of [{accountId:"other"},{incidentId:"other"},{planHash:"c".repeat(64)},
 {previewHash:"invalid"},{externalWrites:true},{authorizationAvailable:true},{scopeGranted:true},
 {reservationCreated:true},{providerReceipt:{id:"fake"}},{state:"connected"},{requiredScope:"app.created"}]) {
 assert.throws(()=>checkedGooglePreview({...good,...change},expected));
}
for (const change of [{summary:"secret"},{startUtc:"wrong"},{endUtc:"wrong"},{status:"tentative"},
 {calendarTarget:"shared"},{availability:"busy"},{notifications:"all"},{defaultReminders:true},
 {conference:true},{visibility:"public"},{attendees:["other"]},{attendees:""}]) {
 assert.throws(()=>checkedGooglePreview({...good,eventPreview:{...good.eventPreview,...change}},expected));
}
assert.throws(()=>checkedGooglePreview(null,expected));
console.log("Calendar preview contract: exact owner, incident, plan/time, nonblocking and disconnected state verified; no provider actions.");
