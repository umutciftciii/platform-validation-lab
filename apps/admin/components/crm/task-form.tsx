"use client";
/**
 * CRM R4 (DP-354, ADR-032 D19): create a task, or change an open one. Separate from logging a
 * past contact (the contact history) and from planning a meeting.
 *
 * - About: a company and/or a person of the site (at least one). Picking a company offers its
 *   people; other people are found by name or e-mail.
 * - When: an optional start day and the due date and time in Amsterdam time (the admin's zone); a
 *   new task is due tomorrow at 17:00. The reminder is a preset (at the due time, 1 hour or 1 day
 *   before) or another time at or before the due time; it appears in the CRM's notifications.
 * - Every refusal names the field it is about.
 */
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_PEOPLE_API,
  CRM_TASK_LIMITS,
  CRM_TASK_PRIORITIES,
  CrmCompanyListResponseSchema,
  CrmCompanyPeopleResponseSchema,
  CrmPeopleListResponseSchema,
  type CrmTask,
  type CrmTaskListResponse,
  type CrmTaskPriority,
} from "@dream/contracts";
import { addDays, dayKey, fromLocalInput, toLocalInput } from "../../lib/crm-calendar";
import { createTask, updateTask, type TaskField } from "../../lib/crm-tasks-client";
import { FIELD, Field, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner } from "../ui";

type Ref = { id: string; name: string };
type PersonRef = { id: string; displayName: string | null };

export interface TaskFormInitial {
  siteId?: string;
  company?: Ref | null;
  person?: PersonRef | null;
}

const HOUR = 3_600_000;
type Preset = "" | "atDue" | "h1" | "d1" | "custom";
const OFFSET: Record<"atDue" | "h1" | "d1", number> = { atDue: 0, h1: HOUR, d1: 24 * HOUR };

function presetOf(task: CrmTask | null): Preset {
  if (!task) return "";
  if (!task.remindAt) return "";
  const diff = Date.parse(task.dueAt) - Date.parse(task.remindAt);
  if (diff === 0) return "atDue";
  if (diff === HOUR) return "h1";
  if (diff === 24 * HOUR) return "d1";
  return "custom";
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function TaskForm({
  sites,
  task = null,
  initial = {},
  currentUserId,
}: {
  /** Sites where the caller reads tasks, with the staff who may be responsible there. */
  sites: CrmTaskListResponse["sites"];
  /** Editing: the open task. */
  task?: CrmTask | null;
  initial?: TaskFormInitial;
  currentUserId: string;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const manageable = sites.filter((s) => s.canManage);

  const [siteId, setSiteId] = useState(
    task?.site.id ?? initial.siteId ?? manageable[0]?.site.id ?? "",
  );
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [due, setDue] = useState(() =>
    task ? toLocalInput(new Date(task.dueAt)) : `${addDays(dayKey(new Date()), 1)}T17:00`,
  );
  const [startsOn, setStartsOn] = useState(task?.startsOn ?? "");
  const [priority, setPriority] = useState<CrmTaskPriority>(task?.priority ?? "NORMAL");
  const [preset, setPreset] = useState<Preset>(presetOf(task));
  const [customRemind, setCustomRemind] = useState(
    task?.remindAt ? toLocalInput(new Date(task.remindAt)) : "",
  );
  const [started, setStarted] = useState(false);
  const owners = sites.find((s) => s.site.id === siteId)?.owners ?? [];
  const [ownerUserId, setOwnerUserId] = useState(
    task?.owner.id ??
      (owners.some((o) => o.id === currentUserId) ? currentUserId : (owners[0]?.id ?? "")),
  );
  const [company, setCompany] = useState<Ref | null>(task?.company ?? initial.company ?? null);
  const [person, setPerson] = useState<PersonRef | null>(task?.person ?? initial.person ?? null);
  const [companyPeopleOf, setCompanyPeopleOf] = useState<{ id: string; people: PersonRef[] }>({
    id: "",
    people: [],
  });
  const [companyQuery, setCompanyQuery] = useState("");
  const [companyHitsOf, setCompanyHitsOf] = useState<{ q: string; items: Ref[] }>({
    q: "",
    items: [],
  });
  const [personQuery, setPersonQuery] = useState("");
  const [personHitsOf, setPersonHitsOf] = useState<{ q: string; items: PersonRef[] }>({
    q: "",
    items: [],
  });
  const companyKey = `${siteId}|${companyQuery.trim()}`;
  const personKey = `${siteId}|${personQuery.trim()}`;
  const companyPeople = company && companyPeopleOf.id === company.id ? companyPeopleOf.people : [];
  const companyHits =
    companyQuery.trim().length >= 2 && companyHitsOf.q === companyKey ? companyHitsOf.items : [];
  const personHits =
    personQuery.trim().length >= 2 && personHitsOf.q === personKey ? personHitsOf.items : [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field: TaskField | null } | null>(null);

  // The people of the chosen company, to pick from.
  useEffect(() => {
    if (!company) return;
    let live = true;
    const cid = company.id;
    getJson(`${ADMIN_CRM_COMPANIES_API}/${encodeURIComponent(cid)}/people`)
      .then((json) => {
        const parsed = CrmCompanyPeopleResponseSchema.safeParse(json);
        if (live && parsed.success) {
          setCompanyPeopleOf({
            id: cid,
            people: parsed.data.people.map((p) => ({ id: p.id, displayName: p.displayName })),
          });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [company]);

  useEffect(() => {
    const q = companyQuery.trim();
    if (q.length < 2 || !siteId) return;
    let live = true;
    const key = companyKey;
    const timer = setTimeout(() => {
      getJson(`${ADMIN_CRM_COMPANIES_API}?${new URLSearchParams({ siteId, q }).toString()}`)
        .then((json) => {
          const parsed = CrmCompanyListResponseSchema.safeParse(json);
          if (live && parsed.success) {
            setCompanyHitsOf({
              q: key,
              items: parsed.data.items.slice(0, 8).map((c) => ({ id: c.id, name: c.name })),
            });
          }
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [companyQuery, siteId, companyKey]);

  useEffect(() => {
    const q = personQuery.trim();
    if (q.length < 2 || !siteId) return;
    let live = true;
    const key = personKey;
    const timer = setTimeout(() => {
      getJson(`${ADMIN_CRM_PEOPLE_API}?${new URLSearchParams({ siteId, q }).toString()}`)
        .then((json) => {
          const parsed = CrmPeopleListResponseSchema.safeParse(json);
          if (live && parsed.success) {
            setPersonHitsOf({
              q: key,
              items: parsed.data.items
                .slice(0, 8)
                .map((p) => ({ id: p.id, displayName: p.displayName })),
            });
          }
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [personQuery, siteId, personKey]);

  const clear = () => setError(null);
  const unnamed = t("crm.timeline.unnamedPerson");

  async function save() {
    const dueAt = fromLocalInput(due);
    if (!title.trim()) return setError({ text: t("crmTasks.errors.needTitle"), field: "title" });
    if (!dueAt) return setError({ text: t("crmTasks.errors.needDue"), field: "dueAt" });
    if (!company && !person) {
      return setError({ text: t("crmTasks.errors.about"), field: "companyId" });
    }
    if (!ownerUserId) {
      return setError({ text: t("crmTasks.errors.needOwner"), field: "ownerUserId" });
    }
    let remindAt: string | null = null;
    if (preset === "custom") {
      const r = fromLocalInput(customRemind);
      if (!r || r > dueAt)
        return setError({ text: t("crmTasks.errors.remindAt"), field: "remindAt" });
      remindAt = r.toISOString();
    } else if (preset) {
      remindAt = new Date(dueAt.getTime() - OFFSET[preset]).toISOString();
    }
    if (startsOn && startsOn > dayKey(dueAt)) {
      return setError({ text: t("crmTasks.errors.starts_after_due"), field: "startsOn" });
    }
    const fields = {
      title,
      description,
      companyId: company?.id ?? null,
      personId: person?.id ?? null,
      ownerUserId,
      startsOn: startsOn || null,
      dueAt: dueAt.toISOString(),
      priority,
      remindAt,
    };
    setBusy(true);
    setError(null);
    const res = task
      ? await updateTask(task.id, { ...fields, version: task.version })
      : await createTask({ ...fields, siteId, status: started ? "IN_PROGRESS" : "TODO" });
    setBusy(false);
    if (!res.ok) {
      setError({ text: res.message, field: res.field });
      return;
    }
    router.push(`/crm/tasks/${res.data.task.id}?saved=1`);
    router.refresh();
  }

  function submit(ev: FormEvent) {
    ev.preventDefault();
    void save();
  }

  const invalid = (f: TaskField) => (error?.field === f ? true : undefined);
  const offered = companyPeople.filter((p) => p.id !== person?.id);

  if (manageable.length === 0 && !task) {
    return (
      <p role="alert" className="text-sm text-danger">
        {t("crmTasks.form.noSite")}
      </p>
    );
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      className="space-y-6"
      aria-label={task ? t("crmTasks.form.titleEdit") : t("crmTasks.form.titleNew")}
    >
      {!task && manageable.length > 1 ? (
        <Field key="site" label={t("crmTasks.fields.siteId")} htmlFor={`${id}-site`}>
          <select
            id={`${id}-site`}
            value={siteId}
            onChange={(e) => {
              clear();
              setSiteId(e.target.value);
              setCompany(null);
              setPerson(null);
              const next = sites.find((s) => s.site.id === e.target.value)?.owners ?? [];
              setOwnerUserId(
                next.some((o) => o.id === currentUserId) ? currentUserId : (next[0]?.id ?? ""),
              );
            }}
            className={FIELD}
          >
            {manageable.map((s) => (
              <option key={s.site.id} value={s.site.id}>
                {s.site.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}

      <Field label={t("crmTasks.fields.title")} htmlFor={`${id}-title`}>
        <input
          id={`${id}-title`}
          type="text"
          value={title}
          maxLength={CRM_TASK_LIMITS.title}
          aria-invalid={invalid("title")}
          onChange={(e) => {
            clear();
            setTitle(e.target.value);
          }}
          className={FIELD}
        />
      </Field>

      <fieldset className="space-y-3">
        <legend className="mb-1.5 block text-sm font-medium text-ink">
          {t("crmTasks.form.about")}
        </legend>
        <p className="text-xs text-ink-3">{t("crmTasks.form.aboutHint")}</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${id}-company`} className="block text-sm text-ink-2">
              {t("crmTasks.fields.companyId")}
            </label>
            {company ? (
              <div
                key="chosen"
                className="flex items-center justify-between gap-2 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate text-ink">{company.name}</span>
                <button
                  type="button"
                  className="text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => {
                    clear();
                    setCompany(null);
                  }}
                >
                  {t("crmTasks.form.remove")}
                </button>
              </div>
            ) : (
              <div key="search" className="space-y-1">
                <input
                  id={`${id}-company`}
                  type="search"
                  value={companyQuery}
                  placeholder={t("crmTasks.form.companySearch")}
                  aria-invalid={invalid("companyId")}
                  onChange={(e) => setCompanyQuery(e.target.value)}
                  className={FIELD}
                  autoComplete="off"
                />
                {companyHits.length ? (
                  <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
                    {companyHits.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="block w-full px-3 py-2 text-left hover:bg-surface-2"
                          onClick={() => {
                            clear();
                            setCompany(c);
                            setCompanyQuery("");
                          }}
                        >
                          {c.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
            {offered.length && !person ? (
              <div key="offered" className="space-y-1">
                <p className="text-xs text-ink-3">{t("crmTasks.form.peopleOfCompany")}</p>
                <ul className="flex flex-wrap gap-2">
                  {offered.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => {
                          clear();
                          setPerson(p);
                        }}
                        className="inline-flex h-8 items-center rounded-full border border-line-strong px-3 text-sm text-ink-2 hover:border-ink-3 hover:text-ink"
                      >
                        + {p.displayName ?? unnamed}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-person`} className="block text-sm text-ink-2">
              {t("crmTasks.fields.personId")}
            </label>
            {person ? (
              <div
                key="chosen"
                className="flex items-center justify-between gap-2 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate text-ink">{person.displayName ?? unnamed}</span>
                <button
                  type="button"
                  className="text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => {
                    clear();
                    setPerson(null);
                  }}
                >
                  {t("crmTasks.form.remove")}
                </button>
              </div>
            ) : (
              <div key="search" className="space-y-1">
                <input
                  id={`${id}-person`}
                  type="search"
                  value={personQuery}
                  placeholder={t("crmTasks.form.personSearch")}
                  aria-invalid={invalid("personId")}
                  onChange={(e) => setPersonQuery(e.target.value)}
                  className={FIELD}
                  autoComplete="off"
                />
                {personHits.length ? (
                  <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
                    {personHits.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          className="block w-full px-3 py-2 text-left hover:bg-surface-2"
                          onClick={() => {
                            clear();
                            setPerson(p);
                            setPersonQuery("");
                          }}
                        >
                          {p.displayName ?? unnamed}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </fieldset>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("crmTasks.fields.ownerUserId")} htmlFor={`${id}-owner`}>
          <select
            id={`${id}-owner`}
            value={ownerUserId}
            aria-invalid={invalid("ownerUserId")}
            onChange={(e) => {
              clear();
              setOwnerUserId(e.target.value);
            }}
            className={FIELD}
          >
            {task && !owners.some((o) => o.id === task.owner.id) ? (
              <option key="current" value={task.owner.id}>
                {task.owner.displayName}
              </option>
            ) : null}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.displayName}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("crmTasks.fields.priority")} htmlFor={`${id}-priority`}>
          <select
            id={`${id}-priority`}
            value={priority}
            aria-invalid={invalid("priority")}
            onChange={(e) => {
              clear();
              setPriority(e.target.value as CrmTaskPriority);
            }}
            className={FIELD}
          >
            {CRM_TASK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(`crmTasks.priority.${p}`)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("crmTasks.fields.startsOn")} htmlFor={`${id}-start`}>
          <input
            id={`${id}-start`}
            type="date"
            value={startsOn}
            aria-invalid={invalid("startsOn")}
            onChange={(e) => {
              clear();
              setStartsOn(e.target.value);
            }}
            className={FIELD}
          />
        </Field>
        <Field
          label={t("crmTasks.fields.dueAt")}
          htmlFor={`${id}-due`}
          hint={t("crmTasks.form.timeZoneHint")}
        >
          <input
            id={`${id}-due`}
            type="datetime-local"
            value={due}
            aria-invalid={invalid("dueAt")}
            onChange={(e) => {
              clear();
              setDue(e.target.value);
            }}
            className={FIELD}
          />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label={t("crmTasks.fields.remindAt")}
          htmlFor={`${id}-remind`}
          hint={t("crmTasks.form.remindHint")}
        >
          <select
            id={`${id}-remind`}
            value={preset}
            aria-invalid={invalid("remindAt")}
            onChange={(e) => {
              clear();
              const next = e.target.value as Preset;
              setPreset(next);
              if (next === "custom" && !customRemind) {
                const d = fromLocalInput(due);
                if (d) setCustomRemind(toLocalInput(new Date(d.getTime() - 2 * HOUR)));
              }
            }}
            className={FIELD}
          >
            <option value="">{t("crmTasks.form.noReminder")}</option>
            <option value="atDue">{t("crmTasks.form.remindPresets.atDue")}</option>
            <option value="h1">{t("crmTasks.form.remindPresets.h1")}</option>
            <option value="d1">{t("crmTasks.form.remindPresets.d1")}</option>
            <option value="custom">{t("crmTasks.form.remindPresets.custom")}</option>
          </select>
        </Field>
        {preset === "custom" ? (
          <Field key="custom" label={t("crmTasks.form.remindPresets.custom")} htmlFor={`${id}-rc`}>
            <input
              id={`${id}-rc`}
              type="datetime-local"
              value={customRemind}
              aria-invalid={invalid("remindAt")}
              onChange={(e) => {
                clear();
                setCustomRemind(e.target.value);
              }}
              className={FIELD}
            />
          </Field>
        ) : null}
      </div>

      <Field label={t("crmTasks.fields.description")} htmlFor={`${id}-description`}>
        <textarea
          id={`${id}-description`}
          value={description}
          maxLength={CRM_TASK_LIMITS.description}
          rows={4}
          aria-invalid={invalid("description")}
          onChange={(e) => {
            clear();
            setDescription(e.target.value);
          }}
          className={TEXTAREA}
        />
      </Field>

      {!task ? (
        <label key="started" className="flex items-center gap-2 text-sm text-ink-2">
          <input
            type="checkbox"
            checked={started}
            onChange={(e) => setStarted(e.target.checked)}
            className="size-4 rounded border-line-strong"
          />
          {t("crmTasks.form.startNow")}
        </label>
      ) : null}

      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error.text}</span>
        </FormMessage>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonStyles.primary} disabled={busy}>
          {busy ? <Spinner key="busy" /> : null}
          <span>{busy ? t("crmTasks.form.saving") : t("crmTasks.form.save")}</span>
        </button>
        <button type="button" className={buttonStyles.secondary} onClick={() => router.back()}>
          {t("crmTasks.form.cancel")}
        </button>
      </div>
    </form>
  );
}
