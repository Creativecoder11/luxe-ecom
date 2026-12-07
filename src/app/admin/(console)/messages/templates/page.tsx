import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getMessageLocale, listTemplates } from "@/modules/messaging/admin.service";
import { isMessageLocale, MESSAGE_LOCALE_LABEL, MESSAGE_LOCALES } from "@/modules/messaging/templates";
import { setMessageLocaleAction } from "../actions";
import { TemplateForm } from "../message-forms";

export const metadata: Metadata = { title: "Message templates" };

async function Templates({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireStaff();
  if (!can(actor, "messaging.view")) return <AccessDenied permission="messaging.view" />;
  const sp = await searchParams;
  const locale = isMessageLocale(sp.lang) ? sp.lang : "en";
  const [templates, current] = await Promise.all([listTemplates(actor, locale), getMessageLocale(actor)]);
  const canEdit = can(actor, "messaging.manage");
  return (
    <>
      <AdminPageHeader
        title="Message templates"
        description="Transactional messages sent by SMS and email. Marketing messages are only ever sent to customers who opted in."
        actions={<Link href="/admin/messages" className={buttonVariants({ variant: "outline", size: "sm" })}>All messages</Link>}
      />
      <Card className="mb-6 max-w-2xl">
        <CardHeader>
          <CardTitle>Language of customer messages</CardTitle>
          <CardDescription>Now {MESSAGE_LOCALE_LABEL[current]}. A message without its own text in that language is sent in English.</CardDescription>
        </CardHeader>
        {canEdit ? (
          <div className="px-5 pb-5">
            <RecordForm action={setMessageLocaleAction} idPrefix="msg-lang" submitLabel="Save language" variant="outline" fields={[{ kind: "select", name: "locale", label: "Language", defaultValue: current, options: MESSAGE_LOCALES.map((l) => ({ value: l, label: MESSAGE_LOCALE_LABEL[l] })) }]} />
          </div>
        ) : null}
      </Card>
      <nav aria-label="Template language" className="mb-4 flex flex-wrap gap-1">
        {MESSAGE_LOCALES.map((l) => (
          <Link key={l} href={`/admin/messages/templates${l === "en" ? "" : `?lang=${l}`}`} aria-current={l === locale ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm font-medium", l === locale ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-muted")}>
            {MESSAGE_LOCALE_LABEL[l]}
          </Link>
        ))}
      </nav>
      <div className="grid gap-6 xl:grid-cols-2">
        {templates.map((t) => (
          <Card key={`${t.locale}-${t.event}-${t.channel}-${t.version}`}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {t.label} · {t.channel === "SMS" ? "SMS" : "Email"}
                <Badge tone={t.isCustom ? "info" : "neutral"}>{t.isCustom ? `Edited · v${t.version}` : t.locale === "en" ? "Default" : "English text used"}</Badge>
                {t.active ? null : <Badge tone="warning">Turned off</Badge>}
              </CardTitle>
            </CardHeader>
            <div className="px-5 pb-5">
              <TemplateForm value={t} canEdit={canEdit} />
              {t.updatedAt ? <p className="mt-2 text-xs text-muted-foreground">Last edited {formatDateTime(t.updatedAt)}</p> : null}
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

export default function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Templates searchParams={searchParams} />
    </Suspense>
  );
}
