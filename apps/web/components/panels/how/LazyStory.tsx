"use client";
import dynamic from "next/dynamic";

/**
 * The story's code in a chunk of its own. The server still renders its four still pictures into the page, so they
 * are there without scripts; in the browser the story's script (and, later, GSAP, which the story fetches itself
 * when the panel is first opened) loads apart from the rest, so home never waits on either.
 */
export const LazyStory = dynamic(() => import("./HowStory").then((m) => m.HowStory));
