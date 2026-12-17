"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { setView } from "./faro";

/** Sets Faro's view once each route is on screen. */
export function FaroView(): null {
  const pathname = usePathname();
  useEffect(() => setView(pathname), [pathname]);
  return null;
}
