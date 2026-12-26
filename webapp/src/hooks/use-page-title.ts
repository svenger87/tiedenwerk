"use client";

import { useEffect, useLayoutEffect } from "react";

const APP_NAME = "Tiedenwerk";

/** What is on the screen and has a name; the one opened last names the tab. */
const open: { title: string }[] = [];
let watch: MutationObserver | null = null;

/** "Calendar – Tiedenwerk"; only the app's name for Home and while a page has no name yet. */
export function documentTitle(title: string | undefined): string {
  return title && title !== APP_NAME ? `${title} – ${APP_NAME}` : APP_NAME;
}

function write() {
  const wanted = documentTitle(open.at(-1)?.title);
  if (document.title !== wanted) document.title = wanted;
}

function register(title: string): () => void {
  const entry = { title };
  open.push(entry);
  write();
  if (!watch) {
    // Next writes the layout's own <title> into the head again when a page's
    // metadata arrives, which can be after the page has rendered.
    watch = new MutationObserver(write);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  return () => {
    open.splice(open.indexOf(entry), 1);
    if (open.length === 0) {
      watch?.disconnect();
      watch = null;
    }
    write();
  };
}

// On the server there is no tab to name, and a layout effect only warns.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Names the page in the browser tab, the history and bookmarks. It is also
 * what a screen reader hears after a tap on a link: Next announces a new page
 * by document.title, and only when that changed. Hence a layout effect, which
 * runs before Next looks. PageHeader calls this with its title; a page without
 * a PageHeader calls it itself.
 */
export function usePageTitle(title: string | undefined) {
  useBrowserLayoutEffect(() => (title ? register(title) : undefined), [title]);
}
