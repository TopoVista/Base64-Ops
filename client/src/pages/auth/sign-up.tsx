import { SignUp } from "@clerk/clerk-react";
import { useLocation } from "react-router-dom";
import Logo from "@/components/logo";
import { getPostAuthRedirect, postAuthRedirectQuery } from "@/lib/auth-redirect";

const SignUpPage = () => {
  const location = useLocation();
  const postAuthRedirect = getPostAuthRedirect(location);
  return (
    <div className="grid min-h-svh lg:grid-cols-2">
      <div className="min-w-0 flex flex-col justify-between gap-10 p-6 md:p-10">
        <Logo />
        <div className="mx-auto flex w-full max-w-sm flex-1 items-center justify-center">
          <SignUp
            routing="hash"
            signInUrl={`/sign-in${postAuthRedirectQuery(postAuthRedirect)}`}
            forceRedirectUrl={postAuthRedirect}
            appearance={{
              elements: {
                card: "shadow-none border border-border rounded-xl",
                headerTitle: "text-2xl font-semibold tracking-tight",
                headerSubtitle: "text-sm text-muted-foreground",
                formButtonPrimary:
                  "bg-primary text-primary-foreground hover:bg-primary/90",
                footerActionLink: "text-primary font-medium",
              },
            }}
          />
        </div>
      </div>
      <div className="relative hidden overflow-hidden border-l bg-gradient-to-br from-zinc-950 via-zinc-900 to-zinc-800 lg:block">
        <div className="absolute inset-0 opacity-50 [background-image:radial-gradient(circle_at_20%_20%,rgba(255,255,255,0.16),transparent_30%),radial-gradient(circle_at_80%_10%,rgba(255,255,255,0.12),transparent_22%),radial-gradient(circle_at_50%_80%,rgba(255,255,255,0.08),transparent_28%)]" />
        <div className="relative flex h-full flex-col justify-end p-10 text-white">
          <p className="max-w-md text-3xl font-semibold leading-tight">
            A private workspace for repository CI investigation.
          </p>
          <p className="mt-4 max-w-md text-sm text-white/70">
            Connect only repositories you are authorized to investigate. Review changes before approval.
          </p>
        </div>
      </div>
    </div>
  );
};

export default SignUpPage;
