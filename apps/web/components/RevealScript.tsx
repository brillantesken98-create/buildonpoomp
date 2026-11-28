"use client";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

// Reveals each [data-reveal] once when it enters the viewport. Content is never left hidden.
export function RevealScript() {
  const pathname = usePathname();
  // Tells the head script the app started; if it never does, that script drops .js and nothing stays hidden.
  useEffect(() => { const root = document.documentElement; root.setAttribute("data-app", ""); root.classList.add("js"); }, []);
  useEffect(() => {
    const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-in)"));
    if (!targets.length) return;
    if (!("IntersectionObserver" in window)) { targets.forEach((el) => el.classList.add("is-in")); return; }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      }
    }, { rootMargin: "0px 0px -12% 0px", threshold: 0.1 });
    targets.forEach((el) => io.observe(el));
    const net = window.setTimeout(() => {
      targets.forEach((el) => { const r = el.getBoundingClientRect(); if (r.top < innerHeight && r.bottom > 0) el.classList.add("is-in"); });
    }, 2500);
    return () => { io.disconnect(); window.clearTimeout(net); };
  }, [pathname]);
  return null;
}
