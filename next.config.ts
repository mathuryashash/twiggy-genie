import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships a WASM build of Postgres; load it from node_modules at runtime instead of bundling it.
  serverExternalPackages: ["@electric-sql/pglite"],
  // The seed data and schema are read from disk at runtime, so include them in the serverless bundle.
  outputFileTracingIncludes: {
    "/**": ["./data/*.json", "./db/schema.sql"],
  },
};

export default nextConfig;
