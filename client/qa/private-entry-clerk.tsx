// Test-only auth shim, aliased exclusively by vite.private-entry.config.ts.
import {useSyncExternalStore} from "react";
const key="base64-private-entry-qa";
const subscribe=(callback:()=>void)=>{window.addEventListener(key,callback);return()=>window.removeEventListener(key,callback)};
const current=()=>sessionStorage.getItem(key)==="signed-in";
function update(signedIn:boolean){sessionStorage.setItem(key,signedIn?"signed-in":"guest");window.dispatchEvent(new Event(key));}
const getToken=async()=>null;
export function useAuth(){const signedIn=useSyncExternalStore(subscribe,current,()=>false);return {isLoaded:true,isSignedIn:signedIn,userId:signedIn?"qa-private-owner":null,getToken};}
export function useUser(){const auth=useAuth();return{isLoaded:true,isSignedIn:auth.isSignedIn,user:auth.isSignedIn?{fullName:"Synthetic QA user",primaryEmailAddress:{emailAddress:"qa@example.invalid"},imageUrl:""}:null};}
export function useClerk(){return {signOut:async()=>update(false)};}
export function SignIn(){return <div><h1>QA sign in</h1><button onClick={()=>update(true)}>QA authenticate</button></div>;}
export function SignUp(){return <div><h1>QA sign up</h1><button onClick={()=>update(true)}>QA authenticate</button></div>;}
