"use client";

import { useCallback, useEffect, useState } from "react";
import { THEME_KEY as KEY } from "./theme-script";

export type ThemePref = "light" | "dark" | "system";
const EVENT = "fos-theme-change";

const read = () => (localStorage.getItem(KEY) as ThemePref | null) ?? "system";

function apply(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  return dark;
}

/** Theme preference, saved on this device. Every component using it stays in step. */
export function useTheme() {
  const [pref, setPrefState] = useState<ThemePref>("system");
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const sync = () => {
      const p = read();
      setPrefState(p);
      setDark(apply(p));
    };
    sync();
    const mq = matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", sync);
    window.addEventListener(EVENT, sync);
    return () => {
      mq.removeEventListener("change", sync);
      window.removeEventListener(EVENT, sync);
    };
  }, []);

  const setPref = useCallback((next: ThemePref) => {
    localStorage.setItem(KEY, next);
    window.dispatchEvent(new Event(EVENT));
  }, []);

  return { pref, dark, setPref };
}
