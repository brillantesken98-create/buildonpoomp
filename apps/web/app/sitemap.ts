import type { MetadataRoute } from "next";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://buildonpoomp.fun";

// Static routes only. Coin pages join this list once real coins exist.
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE}/coins`, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE}/launch`, changeFrequency: "monthly", priority: 0.8 },
  ];
}
