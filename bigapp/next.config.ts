import type { NextConfig } from "next";

// /api/* is served directly by Route Handlers under app/api/ now -- the
// API used to be a separate Express service (mail_justu_api); its logic
// was absorbed in here (see lib/api/). No proxying needed.
//
// output: "standalone" -> slim Docker image (see Dockerfile). The Dockerfile
// copies scripts/ in separately. scripts/bootstrap-admin.js runs as plain
// node outside Next and imports mysql2 + bcryptjs, so those are kept as real
// packages (serverExternalPackages) instead of bundled into server chunks --
// otherwise standalone's node_modules wouldn't contain them.
const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["mysql2", "bcryptjs"],
  async redirects() {
    return [{ source: "/", destination: "/webmail", permanent: false }];
  },
};

export default nextConfig;
