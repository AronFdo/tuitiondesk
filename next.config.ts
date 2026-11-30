import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: {
    serverActions: {
      bodySizeLimit: "26mb",
    },
    // Keep each page a person has opened in their browser for 60 seconds, so
    // going back to it is instant instead of another server round trip. It is
    // per person and in memory only. Every save clears it: actions call
    // refresh() or revalidatePath(), and so does any action that sets cookies
    // (sign-in, sign-out). Changes made by someone else show within a minute.
    // The attendance scan screen updates itself; closing the session clears it.
    staleTimes: {
      dynamic: 60,
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/sign/**",
      },
    ],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
