import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export const authUserQuery = queryOptions({
  queryKey: ["auth-user"],
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  queryFn: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    return data.user;
  },
});

export const profileQuery = queryOptions({
  queryKey: ["profile"],
  staleTime: 60_000,
  queryFn: async ({ client }) => {
    const user = await client.ensureQueryData(authUserQuery);
    if (!user) throw new Error('Sign in to access your profile');
    const { data, error } = await supabase
      .from("profiles")
      .select("id, display_name, locale")
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw error;
    return data;
  },
});

export const membershipQuery = queryOptions({
  queryKey: ["membership"],
  staleTime: 5 * 60_000,
  queryFn: async ({ client }) => {
    const user = await client.ensureQueryData(authUserQuery);
    if (!user) throw new Error('Sign in to access your business');
    const { data, error } = await supabase
      .from("org_members")
      .select("role, organizations(id, name, reporting_currency)")
      .eq("user_id", user.id)
      .order("created_at")
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  },
});

export const projectsQuery = (orgId: string) =>
  queryOptions({
    queryKey: ["projects", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("projects")
        .select("id, code, name, location, status, currency, original_budget, contract_value")
        .eq("org_id", orgId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

export const WRITE_ROLES = ["owner", "admin", "accountant", "project_manager", "member"];
