export type EvidenceState="matched"|"incomplete"|"unknown"|"drift";
export type Target={provider:"vercel"|"render";projectOrServiceId:string;domain:string|null};
export type Identity={kind:"check_run"|"commit_status";appId:string;context:string};
export type Component={id:string;repoId:string;revision:string;target:Target;requiredChecks:Identity[];deployment:{target:Target;observedAt:string;complete:boolean;currentId:string|null;currentIdAtEnd:string|null;records:{target:Target;id:string;repoId:string|null;revision:string|null;state:string}[]}|null;ci:{repoId:string;revision:string;observedAt:string;complete:boolean;ordering:string;records:{repoId:string;revision:string;identity:Identity;ordinal:number;recordId:string;state:string}[]}|null};
export type DeclaredPacket={schemaVersion:2;releaseId:string;asOf:string;maxAgeSeconds:number;maxSkewSeconds:number;components:Component[]};
type Finding={state:EvidenceState;reason:string};
export type DeclaredReview={schemaVersion:2;verification:"declared-import-not-independently-verified";asOf:string;releaseId:string;status:EvidenceState;skewExceeded:boolean;components:{id:string;deployment:Finding;ci:Finding;status:EvidenceState}[];limitations:string[]};
export function parseDeclaredReleaseV2(raw:string):DeclaredPacket;
export function reviewDeclaredReleaseV2(raw:string):DeclaredReview;
