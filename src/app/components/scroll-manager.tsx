import { useEffect } from "react";
import { Outlet, useLocation } from "react-router";

import { TawkWidget } from "./tawk-widget";

const PUBLIC_SEO: Record<string, { title: string; description: string }> = {
  "/": {
    title: "Rankio – AI Visibility & Website Analysis Tool",
    description:
      "Discover how visible your website is to AI search engines with Rankio. Analyse your AI visibility score and identify opportunities to improve.",
  },
  "/contact": {
    title: "Contact Rankio | AI Visibility Report Support",
    description:
      "Contact Rankio for help with AI visibility reports, billing, technical support, or business partnerships.",
  },
  "/terms": {
    title: "Terms of Use | Rankio",
    description: "Read the terms that apply when you use Rankio's AI visibility analysis and website reporting service.",
  },
  "/privacy": {
    title: "Privacy Policy | Rankio",
    description: "Learn how Rankio handles account, website analysis, and contact information.",
  },
  "/refund-policy": {
    title: "Refund Policy | Rankio",
    description: "Review Rankio's refund and cancellation policy for AI visibility reports and related services.",
  },
};

function setMeta(attribute: "name" | "property", key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.content = content;
}

function updateSeo(pathname: string) {
  const page = PUBLIC_SEO[pathname];
  const indexable = Boolean(page);
  const title = page?.title ?? "Rankio – AI Visibility & Website Analysis Tool";
  const description = page?.description ?? PUBLIC_SEO["/"].description;
  const canonicalPath = pathname === "/" ? "/" : pathname.replace(/\/$/, "");
  const canonicalUrl = `https://www.rankio.ai${canonicalPath}`;

  document.title = title;
  setMeta("name", "description", description);
  setMeta("name", "robots", indexable ? "index,follow" : "noindex,nofollow");
  setMeta("property", "og:type", "website");
  setMeta("property", "og:site_name", "Rankio");
  setMeta("property", "og:title", title);
  setMeta("property", "og:description", description);
  setMeta("property", "og:url", canonicalUrl);
  setMeta("property", "og:image", "https://www.rankio.ai/rankio-og.png");
  setMeta("property", "og:image:alt", "Rankio AI visibility analysis banner");
  setMeta("name", "twitter:card", "summary_large_image");
  setMeta("name", "twitter:title", title);
  setMeta("name", "twitter:description", description);
  setMeta("name", "twitter:image", "https://www.rankio.ai/rankio-og.png");

  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.rel = "canonical";
    document.head.appendChild(canonical);
  }
  canonical.href = canonicalUrl;
}

export function ScrollManager() {
  const location = useLocation();

  useEffect(() => {
    updateSeo(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    if (location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) {
        target.scrollIntoView({ behavior: "auto", block: "start" });
      }
      return;
    }

    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location.pathname, location.search, location.hash]);

  return (
    <>
      <TawkWidget />
      <Outlet />
    </>
  );
}
