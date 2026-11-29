import type { NextConfig } from "next";

// The dev-only test wallet is compiled in for localnet and for nothing else. Two locks, both set here at build time:
// the import "bop-test-wallet" resolves to the real file only in a localnet build (an empty stub otherwise), and
// BOP_TEST_WALLET is a constant the bundler folds, so the import() itself is dropped from other builds.
// scripts/check-no-test-wallet.mjs searches a finished build to prove it.
const localnet = process.env.NEXT_PUBLIC_CLUSTER === "localnet";

/** The RPC origin the browser talks to, and its websocket (web3.js uses the next port up when the URL names a port). */
function rpcSources(): string[] {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_RPC_URL ?? "");
    if (url.protocol !== "http:" && url.protocol !== "https:") return [];
    const ws = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.hostname}`;
    return [url.origin, url.port ? `${ws}:${Number(url.port) + 1}` : ws];
  } catch {
    return [];
  }
}

// Headers for the site's own pages. /launch and the coin page's claim button open a wallet, so no other site may
// frame them (frame-ancestors, X-Frame-Options). The rest is the second line behind React's escaping: scripts only
// from this site, no plugins, forms only to this site, connections only to this site and the configured RPC.
// 'unsafe-inline' stays for scripts because Next.js writes inline bootstrap scripts into prerendered pages and a
// nonce would switch prerendering off; development also needs 'unsafe-eval'.
// The metadata files (/m) and the API routes send their own, stricter policies and are left out here.
const pagePolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  ["connect-src 'self'", ...rpcSources()].join(" "),
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The site is one page of panels. The old screens' addresses lead into it; a query string (the launch form's
  // prefill) is carried over. /coins has no panel of its own any more: the coins are on home.
  async redirects() {
    return [
      { source: "/launch", destination: "/#launch", permanent: false },
      { source: "/coins", destination: "/#coins", permanent: false },
    ];
  },
  async headers() {
    return [{
      source: "/((?!api/|m/).*)",
      headers: [
        { key: "Content-Security-Policy", value: pagePolicy },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    }];
  },
  env: { BOP_TEST_WALLET: localnet ? "on" : "off" },
  turbopack: { resolveAlias: { "bop-test-wallet": localnet ? "./lib/wallet/test-wallet.ts" : "./lib/wallet/test-wallet.off.ts" } },
  // The owner's server reads .next. A second build (an agent's, a check's) goes somewhere else: NEXT_DIST_DIR=.next-agent.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
