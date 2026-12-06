"use client";

import type { RedirectedReference } from "@dream/contracts";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx } from "../ui";

/**
 * DP-215: the canonical or links of a draft that point at the source of an active redirect of the
 * site. Information only: the draft is changed and published the usual way. `onUseTarget` (when
 * given) puts the redirect's target into the canonical field of the form, unsaved.
 */
export function RedirectedReferences({
  references,
  onUseTarget,
  className,
}: {
  references: readonly RedirectedReference[];
  onUseTarget?: ((reference: RedirectedReference) => void) | undefined;
  className?: string;
}) {
  const t = useT();
  if (!references.length) return null;
  return (
    <section
      aria-label={t("catalog.common.redirected.label")}
      data-warning="redirected-references"
      className={cx(
        "space-y-2 rounded-lg bg-amber-soft px-3 py-2 text-xs text-amber-ink",
        className,
      )}
    >
      <p className="flex items-start gap-2">
        <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
        <span className="min-w-0 break-words">
          <span className="font-medium">{t("catalog.common.redirected.label")}. </span>
          {t("catalog.common.redirected.intro")}
        </span>
      </p>
      <ul className="space-y-1 pl-6">
        {references.map((r) => (
          <li
            key={`${r.kind}-${r.field ?? ""}-${r.path}`}
            className="flex flex-wrap items-center gap-2 break-all"
          >
            <span className="min-w-0">
              {r.kind === "canonical"
                ? t("catalog.common.redirected.canonical", { path: r.path, target: r.target })
                : t("catalog.common.redirected.link", {
                    path: r.path,
                    field: r.field ?? "",
                    target: r.target,
                  })}
            </span>
            {onUseTarget && r.kind === "canonical" && r.target.startsWith("/") ? (
              <button
                type="button"
                className={cx(buttonStyles.secondary, "h-8 px-3 text-xs")}
                onClick={() => onUseTarget(r)}
              >
                {t("catalog.common.redirected.useTarget", { target: r.target })}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
