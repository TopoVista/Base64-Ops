// Test-only auth shim, aliased exclusively by vite.private-entry.config.ts.
import {useSyncExternalStore} from "react";
const key="base64-private-entry-qa";
const subscribe=(callback:()=>void)=>{window.addEventListener(key,callback);return()=>window.removeEventListener(key,callback)};
const current=()=>sessionStorage.getItem(key)??"guest";
function update(signedIn:boolean){sessionStorage.setItem(key,signedIn?"A":"guest");window.dispatchEvent(new Event(key));}
const tokens:Record<string,()=>Promise<string>>={A:async()=>"synthetic-A",B:async()=>"synthetic-B",C:async()=>"synthetic-C",K:async()=>"fixture."+btoa(JSON.stringify({sub:"qa-owner-K"}))+".fixture"};
export function useAuth(){const account=useSyncExternalStore(subscribe,current,()=>"guest");const signedIn=account!=="guest";return {isLoaded:true,isSignedIn:signedIn,userId:signedIn?`qa-owner-${account==="C"?"A":account}`:null,sessionId:signedIn?`qa-session-${account}`:null,getToken:tokens[account]??tokens.A};}
export function useUser(){const auth=useAuth();return{isLoaded:true,isSignedIn:auth.isSignedIn,user:auth.isSignedIn?{fullName:"Synthetic QA user",primaryEmailAddress:{emailAddress:"qa@example.invalid"},imageUrl:""}:null};}
export function useClerk(){return {signOut:async()=>update(false)};}
export function SignIn(){return <div><h1>QA sign in</h1><button onClick={()=>update(true)}>QA authenticate</button></div>;}
export function SignUp(){return <div><h1>QA sign up</h1><button onClick={()=>update(true)}>QA authenticate</button></div>;}
