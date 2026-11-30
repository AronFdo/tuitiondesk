import { cache } from "react";
import { io } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { MembershipRole } from "@/lib/supabase/database.types";

export type StaffContext = {
  userId: string;
  role: Extract<MembershipRole, "admin" | "teacher">;
  institute: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    logo_path: string | null;
    timezone: string;
    updated_at: string;
  };
  fullName: string | null;
};

export type ParentContext = {
  userId: string;
  institute: {
    id: string;
    name: string;
    logo_path: string | null;
    updated_at: string;
  };
  fullName: string | null;
};

// The signed-in user's id, or null. getClaims verifies the access token
// locally against the project's signing keys (cached across requests), so
// unlike getUser it does not call the Auth server on every page load. Projects
// still on a shared JWT secret fall back to getUser inside getClaims.
//
// cache() runs this once per render, so the layout and page share one check.
// Server actions and route handlers are not part of a render and run it fresh.
export const getSessionUserId = cache(async (): Promise<string | null> => {
  // Session checks compare token expiry to the current time. io() keeps that
  // out of the static shell without blocking link prefetch the way connection() does.
  await io();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims.sub) {
    return null;
  }
  return data.claims.sub;
});

type Session = {
  userId: string;
  role: MembershipRole;
  fullName: string | null;
  institute: StaffContext["institute"];
};

// Profile, membership and institute for the active institute, fetched in
// parallel. All three only need the user id: row security already limits
// memberships and institutes to the active institute, and each row is still
// matched against profile.active_institute_id below.
const getSession = cache(async (): Promise<Session | null> => {
  const userId = await getSessionUserId();
  if (!userId) {
    return null;
  }

  const supabase = await createClient();
  const [profileResult, membershipsResult, institutesResult] = await Promise.all([
    supabase
      .from("profiles")
      .select("active_institute_id, full_name")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("memberships")
      .select("institute_id, role")
      .eq("profile_id", userId),
    supabase
      .from("institutes")
      .select("id, name, phone, address, logo_path, timezone, updated_at"),
  ]);

  const instituteId = profileResult.data?.active_institute_id;
  if (!instituteId) {
    return null;
  }
  const membership = membershipsResult.data?.find(
    (row) => row.institute_id === instituteId,
  );
  const institute = institutesResult.data?.find((row) => row.id === instituteId);
  if (!membership || !institute) {
    return null;
  }

  return {
    userId,
    role: membership.role,
    fullName: profileResult.data?.full_name ?? null,
    institute,
  };
});

export const getStaff = cache(async (): Promise<StaffContext | null> => {
  const session = await getSession();
  if (session?.role !== "admin" && session?.role !== "teacher") {
    return null;
  }
  return {
    userId: session.userId,
    role: session.role,
    institute: session.institute,
    fullName: session.fullName,
  };
});

export const getParent = cache(async (): Promise<ParentContext | null> => {
  const session = await getSession();
  if (session?.role !== "parent") {
    return null;
  }
  const { id, name, logo_path, updated_at } = session.institute;
  return {
    userId: session.userId,
    institute: { id, name, logo_path, updated_at },
    fullName: session.fullName,
  };
});
