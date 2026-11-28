import type { ReactNode } from "react";
import { CrmNav } from "../../../components/crm/crm-nav";
import { requireStaffSession } from "../../../lib/server-session";

/**
 * CRM-3 (ADR-032 D11): every CRM page carries the section bar (overview, companies, people).
 * CRM-6 (ADR-032 D15): plus "E-mail" while the e-mail integration is on for the user.
 */
export default async function CrmLayout({ children }: { children: ReactNode }) {
  const session = await requireStaffSession();
  return (
    <div className="space-y-6 sm:space-y-8">
      <CrmNav email={session.features?.emailTracking === true} />
      {children}
    </div>
  );
}
