import { redirect } from "next/navigation";

/**
 * CRM R4's reminders page moved to the console-wide notification center (DP-404, ADR-034); old
 * links and bookmarks land there.
 */
export default function CrmNotificationsMoved(): never {
  redirect("/notifications");
}
