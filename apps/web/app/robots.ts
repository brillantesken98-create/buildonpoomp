import type { MetadataRoute } from "next";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://buildonpoomp.fun";

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/kit", "/early/", "/epoch-files/"] }, sitemap: `${SITE}/sitemap.xml`, host: SITE };
}
