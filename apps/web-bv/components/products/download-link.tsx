"use client";

import type { AnchorHTMLAttributes, MouseEvent } from "react";

import { newDownloadOp, withDownloadOp } from "@/lib/member-paths";

/**
 * DP-468 (ADR-039 D6): a document download link whose every click carries a fresh operation key
 * (`?op=`). The download route forwards it; the API records each click once and delivers a
 * technical repeat of the same click (a retried request) without a second record. Without
 * JavaScript the plain link still downloads (recorded per request).
 */
export function DownloadLink({
  href,
  onClick,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  function stamp(event: MouseEvent<HTMLAnchorElement>) {
    event.currentTarget.href = withDownloadOp(href, newDownloadOp());
    onClick?.(event);
  }
  return <a href={href} onClick={stamp} {...rest} />;
}
