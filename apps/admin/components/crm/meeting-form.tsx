"use client";
/**
 * CRM R1 (DP-351, ADR-032 D16): plan a meeting, or change a planned one. Separate from logging a
 * past contact (the contact history): a planned meeting may lie in the future and joins the
 * history only when it is marked as held.
 *
 * - With whom: a company and/or people of the site (at least one). Picking a company offers its
 *   people; other people are found by name or e-mail.
 * - When: start and end in Amsterdam time (the admin's zone); a new meeting starts at the next
 *   full hour (or 09:00 of a chosen day) and lasts an hour; moving the start keeps the length.
 * - An overlap with another planned meeting of the same responsible staff member or person is a
 *   warning (the API answers `meeting_conflict`): the form names the other meetings and saves on
 *   "Save anyway". Every refusal names the field it is about.
 */
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_PEOPLE_API,
  CRM_MEETING_LIMITS,
  CRM_MEETING_REMINDERS,
  CrmCompanyListResponseSchema,
  CrmCompanyPeopleResponseSchema,
  CrmPeopleListResponseSchema,
  type CrmMeeting,
  type CrmMeetingConflictsResponse,
  type CrmMeetingListResponse,
} from "@dream/contracts";
import { fromLocalInput, toLocalInput } from "../../lib/crm-calendar";
import {
  createMeeting,
  meetingConflicts,
  updateMeeting,
  type MeetingField,
} from "../../lib/crm-meetings-client";
import { FIELD, Field, FormMessage, TEXTAREA } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { buttonStyles, cx, Spinner } from "../ui";

type Ref = { id: string; name: string };
type PersonRef = { id: string; displayName: string | null };

export interface MeetingFormInitial {
  siteId?: string;
  company?: Ref | null;
  people?: PersonRef[];
  /** A day (`YYYY-MM-DD`) the new meeting should be on. */
  day?: string;
}

const HOUR = 3_600_000;

function nextFullHour(now = Date.now()): Date {
  return new Date(Math.ceil((now + 60_000) / HOUR) * HOUR);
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

export function MeetingForm({
  sites,
  meeting = null,
  initial = {},
  currentUserId,
}: {
  /** Sites where the caller plans meetings, with their eligible staff. */
  sites: CrmMeetingListResponse["sites"];
  /** Editing: the planned meeting. */
  meeting?: CrmMeeting | null;
  initial?: MeetingFormInitial;
  currentUserId: string;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const id = useId();
  const conflictTime = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const conflictClock = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const manageable = sites.filter((s) => s.canManage);

  const startDefault = useMemo(() => {
    if (meeting) return new Date(meeting.startsAt);
    if (initial.day) return fromLocalInput(`${initial.day}T09:00`) ?? nextFullHour();
    return nextFullHour();
  }, [meeting, initial.day]);
  const [siteId, setSiteId] = useState(
    meeting?.site.id ?? initial.siteId ?? manageable[0]?.site.id ?? "",
  );
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [description, setDescription] = useState(meeting?.description ?? "");
  const [start, setStart] = useState(toLocalInput(startDefault));
  const [end, setEnd] = useState(
    toLocalInput(meeting ? new Date(meeting.endsAt) : new Date(startDefault.getTime() + HOUR)),
  );
  const [location, setLocation] = useState(meeting?.location ?? "");
  const [onlineUrl, setOnlineUrl] = useState(meeting?.onlineUrl ?? "");
  const owners = sites.find((s) => s.site.id === siteId)?.owners ?? [];
  const [ownerUserId, setOwnerUserId] = useState(
    meeting?.owner.id ??
      (owners.some((o) => o.id === currentUserId) ? currentUserId : (owners[0]?.id ?? "")),
  );
  const [reminder, setReminder] = useState<string>(
    meeting ? (meeting.reminderMinutes === null ? "" : String(meeting.reminderMinutes)) : "30",
  );
  const [company, setCompany] = useState<Ref | null>(meeting?.company ?? initial.company ?? null);
  const [people, setPeople] = useState<PersonRef[]>(meeting?.people ?? initial.people ?? []);
  // Answers are kept with what they answer, so a stale answer is never shown.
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
  const [error, setError] = useState<{ text: string; field: MeetingField | null } | null>(null);
  const [conflicts, setConflicts] = useState<CrmMeetingConflictsResponse["conflicts"] | null>(null);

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

  // Company search (two letters or more, after a short pause).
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

  // Person search.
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

  const clear = () => {
    setError(null);
    setConflicts(null);
  };
  const addPerson = (p: PersonRef) => {
    clear();
    setPeople((list) => (list.some((x) => x.id === p.id) ? list : [...list, p]));
  };
  const removePerson = (pid: string) => {
    clear();
    setPeople((list) => list.filter((x) => x.id !== pid));
  };
  const onStart = (value: string) => {
    clear();
    const before = fromLocalInput(start);
    const after = fromLocalInput(value);
    const prevEnd = fromLocalInput(end);
    setStart(value);
    // Moving the start keeps the meeting's length.
    if (before && after && prevEnd && prevEnd > before) {
      setEnd(toLocalInput(new Date(after.getTime() + (prevEnd.getTime() - before.getTime()))));
    }
  };

  async function save(allowConflict: boolean) {
    const s = fromLocalInput(start);
    const e = fromLocalInput(end);
    if (!title.trim()) return setError({ text: t("crmMeetings.errors.needTitle"), field: "title" });
    if (!s) return setError({ text: t("crmMeetings.errors.needStart"), field: "startsAt" });
    if (!e || e <= s) return setError({ text: t("crmMeetings.errors.endsAt"), field: "endsAt" });
    if (!company && people.length === 0) {
      return setError({ text: t("crmMeetings.errors.withWhom"), field: "companyId" });
    }
    if (!ownerUserId) {
      return setError({ text: t("crmMeetings.errors.needOwner"), field: "ownerUserId" });
    }
    const fields = {
      title,
      description,
      startsAt: s.toISOString(),
      endsAt: e.toISOString(),
      location,
      onlineUrl,
      ownerUserId,
      reminderMinutes: reminder
        ? (Number(reminder) as (typeof CRM_MEETING_REMINDERS)[number])
        : null,
      companyId: company?.id ?? null,
      personIds: people.map((p) => p.id),
      allowConflict,
    };
    setBusy(true);
    setError(null);
    const res = meeting
      ? await updateMeeting(meeting.id, { ...fields, version: meeting.version })
      : await createMeeting({ ...fields, siteId });
    if (!res.ok) {
      if (res.rule === "meeting_conflict") {
        const found = await meetingConflicts({
          siteId,
          startsAt: fields.startsAt,
          endsAt: fields.endsAt,
          ownerUserId,
          personIds: fields.personIds,
          ...(meeting ? { exceptId: meeting.id } : {}),
        });
        setBusy(false);
        setConflicts(found.ok ? found.data.conflicts : []);
        return;
      }
      setBusy(false);
      setError({ text: res.message, field: res.field });
      return;
    }
    setBusy(false);
    router.push(`/crm/calendar/${res.data.meeting.id}?saved=1`);
    router.refresh();
  }

  function submit(ev: FormEvent) {
    ev.preventDefault();
    void save(false);
  }

  const invalid = (f: MeetingField) => (error?.field === f ? true : undefined);
  const offered = companyPeople.filter((p) => !people.some((x) => x.id === p.id));

  if (manageable.length === 0 && !meeting) {
    return (
      <p role="alert" className="text-sm text-danger">
        {t("crmMeetings.form.noSite")}
      </p>
    );
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      className="space-y-6"
      aria-label={meeting ? t("crmMeetings.form.titleEdit") : t("crmMeetings.form.titleNew")}
    >
      {!meeting && manageable.length > 1 ? (
        <Field key="site" label={t("crmMeetings.fields.siteId")} htmlFor={`${id}-site`}>
          <select
            id={`${id}-site`}
            value={siteId}
            onChange={(e) => {
              clear();
              setSiteId(e.target.value);
              setCompany(null);
              setPeople([]);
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

      <Field label={t("crmMeetings.fields.title")} htmlFor={`${id}-title`}>
        <input
          id={`${id}-title`}
          type="text"
          value={title}
          maxLength={CRM_MEETING_LIMITS.title}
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
          {t("crmMeetings.form.withWhom")}
        </legend>
        <p className="text-xs text-ink-3">{t("crmMeetings.form.withWhomHint")}</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${id}-company`} className="block text-sm text-ink-2">
              {t("crmMeetings.fields.companyId")}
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
                  {t("crmMeetings.form.remove")}
                </button>
              </div>
            ) : (
              <div key="search" className="space-y-1">
                <input
                  id={`${id}-company`}
                  type="search"
                  value={companyQuery}
                  placeholder={t("crmMeetings.form.companySearch")}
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
            {offered.length ? (
              <div key="offered" className="space-y-1">
                <p className="text-xs text-ink-3">{t("crmMeetings.form.peopleOfCompany")}</p>
                <ul className="flex flex-wrap gap-2">
                  {offered.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => addPerson(p)}
                        className="inline-flex h-8 items-center rounded-full border border-line-strong px-3 text-sm text-ink-2 hover:border-ink-3 hover:text-ink"
                      >
                        + {p.displayName ?? t("crm.timeline.unnamedPerson")}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-person`} className="block text-sm text-ink-2">
              {t("crmMeetings.fields.personIds")}
            </label>
            {people.length ? (
              <ul key="people" className="flex flex-wrap gap-2">
                {people.map((p) => (
                  <li
                    key={p.id}
                    className="inline-flex h-8 items-center gap-2 rounded-full bg-petrol-soft px-3 text-sm text-petrol-strong ring-1 ring-inset ring-petrol/25"
                  >
                    {p.displayName ?? t("crm.timeline.unnamedPerson")}
                    <button
                      type="button"
                      onClick={() => removePerson(p.id)}
                      aria-label={t("crmMeetings.form.removePerson", {
                        name: p.displayName ?? t("crm.timeline.unnamedPerson"),
                      })}
                      className="text-petrol-strong/70 hover:text-petrol-strong"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {people.length < CRM_MEETING_LIMITS.people ? (
              <div key="search" className="space-y-1">
                <input
                  id={`${id}-person`}
                  type="search"
                  value={personQuery}
                  placeholder={t("crmMeetings.form.peopleSearch")}
                  aria-invalid={invalid("personIds")}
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
                            addPerson(p);
                            setPersonQuery("");
                          }}
                        >
                          {p.displayName ?? t("crm.timeline.unnamedPerson")}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </fieldset>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label={t("crmMeetings.fields.startsAt")}
          htmlFor={`${id}-start`}
          hint={t("crmMeetings.form.timeZoneHint")}
        >
          <input
            id={`${id}-start`}
            type="datetime-local"
            value={start}
            aria-invalid={invalid("startsAt")}
            onChange={(e) => onStart(e.target.value)}
            className={FIELD}
          />
        </Field>
        <Field label={t("crmMeetings.fields.endsAt")} htmlFor={`${id}-end`}>
          <input
            id={`${id}-end`}
            type="datetime-local"
            value={end}
            aria-invalid={invalid("endsAt")}
            onChange={(e) => {
              clear();
              setEnd(e.target.value);
            }}
            className={FIELD}
          />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("crmMeetings.fields.location")} htmlFor={`${id}-location`}>
          <input
            id={`${id}-location`}
            type="text"
            value={location}
            maxLength={CRM_MEETING_LIMITS.location}
            aria-invalid={invalid("location")}
            onChange={(e) => {
              clear();
              setLocation(e.target.value);
            }}
            className={FIELD}
          />
        </Field>
        <Field
          label={t("crmMeetings.fields.onlineUrl")}
          htmlFor={`${id}-url`}
          hint={t("crmMeetings.form.onlineHint")}
        >
          <input
            id={`${id}-url`}
            type="url"
            inputMode="url"
            value={onlineUrl}
            maxLength={CRM_MEETING_LIMITS.onlineUrl}
            aria-invalid={invalid("onlineUrl")}
            placeholder="https://"
            onChange={(e) => {
              clear();
              setOnlineUrl(e.target.value);
            }}
            className={FIELD}
          />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("crmMeetings.fields.ownerUserId")} htmlFor={`${id}-owner`}>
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
            {meeting && !owners.some((o) => o.id === meeting.owner.id) ? (
              <option key="current" value={meeting.owner.id}>
                {meeting.owner.displayName}
              </option>
            ) : null}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.displayName}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("crmMeetings.fields.reminderMinutes")} htmlFor={`${id}-reminder`}>
          <select
            id={`${id}-reminder`}
            value={reminder}
            onChange={(e) => {
              clear();
              setReminder(e.target.value);
            }}
            className={FIELD}
          >
            <option value="">{t("crmMeetings.reminder.none")}</option>
            {CRM_MEETING_REMINDERS.map((m) => (
              <option key={m} value={String(m)}>
                {t(`crmMeetings.reminder.r${m}`)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field label={t("crmMeetings.fields.description")} htmlFor={`${id}-description`}>
        <textarea
          id={`${id}-description`}
          value={description}
          maxLength={CRM_MEETING_LIMITS.description}
          rows={4}
          aria-invalid={invalid("description")}
          onChange={(e) => {
            clear();
            setDescription(e.target.value);
          }}
          className={TEXTAREA}
        />
      </Field>

      {conflicts ? (
        <div
          key="conflicts"
          role="alert"
          className="space-y-3 rounded-xl border border-amber/40 bg-amber-soft p-4 text-sm"
        >
          <p className="font-medium text-ink">{t("crmMeetings.form.conflictTitle")}</p>
          <p className="text-ink-2">{t("crmMeetings.form.conflictText")}</p>
          {conflicts.length ? (
            <ul className="list-disc space-y-1 pl-5 text-ink-2">
              {conflicts.map((c) => (
                <li key={c.id}>
                  <a
                    href={`/crm/calendar/${c.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-ink underline-offset-2 hover:underline"
                  >
                    {c.title}
                  </a>{" "}
                  · {conflictTime.format(new Date(c.startsAt))}–
                  {conflictClock.format(new Date(c.endsAt))} ·{" "}
                  {c.sameOwner
                    ? t("crmMeetings.form.conflictSameOwner", { name: c.owner.displayName })
                    : t("crmMeetings.form.conflictSamePeople", {
                        names: c.people
                          .map((p) => p.displayName ?? t("crm.timeline.unnamedPerson"))
                          .join(", "),
                      })}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonStyles.primary}
              disabled={busy}
              onClick={() => void save(true)}
            >
              {t("crmMeetings.form.saveAnyway")}
            </button>
            <button
              type="button"
              className={buttonStyles.secondary}
              onClick={() => setConflicts(null)}
            >
              {t("crmMeetings.form.changeTime")}
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error.text}</span>
        </FormMessage>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonStyles.primary} disabled={busy}>
          {busy ? <Spinner key="busy" /> : null}
          <span>{busy ? t("crmMeetings.form.saving") : t("crmMeetings.form.save")}</span>
        </button>
        <button type="button" className={cx(buttonStyles.secondary)} onClick={() => router.back()}>
          {t("crmMeetings.form.cancel")}
        </button>
      </div>
    </form>
  );
}
