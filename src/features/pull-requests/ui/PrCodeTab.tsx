import type { ReactNode } from "react";

/**
 * The Code tab. For now it shows the owner's diff reader as it is; the commit picker, viewed
 * files and inline review comments arrive with the review work and keep this entry point.
 */
export function PrCodeTab({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-pr-code>
      {children}
    </div>
  );
}
