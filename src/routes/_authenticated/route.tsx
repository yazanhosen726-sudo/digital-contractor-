import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { authUserQuery } from "@/lib/org";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ context }) => {
    if (!import.meta.env["VITE_SUPABASE_URL"] || !import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"]) {
      throw redirect({ to: "/auth" });
    }
    let user = null;
    try {
      user = await context.queryClient.ensureQueryData(authUserQuery);
    } catch {
      throw redirect({ to: "/auth" });
    }
    if (!user) throw redirect({ to: "/auth" });
    return { user };
  },
  component: () => <Outlet />,
});
