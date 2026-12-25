"use client";

import type { ComponentProps, ReactNode } from "react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/action";

/** Like ActionForm, for cards that leave the page once decided: the message still appears after the form is gone. */
export function ReviewForm({ action, children, ...rest }: { action: (state: ActionState, fd: FormData) => Promise<ActionState>; children: ReactNode } & Omit<ComponentProps<"form">, "action" | "children">) {
  return (
    <form
      {...rest}
      action={async (fd) => {
        try {
          const res = await action(null, fd);
          if (res?.ok) toast.success(res.message ?? "Saved");
          else toast.error(res?.error ?? "That did not work. Try again.");
        } catch {
          toast.error("The server could not be reached. Try again.");
        }
      }}
    >
      {children}
    </form>
  );
}
