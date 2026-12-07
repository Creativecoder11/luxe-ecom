import Link from "next/link";
import { AdminPageHeader } from "@/components/admin/page-header";
import { Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { staffNavigation } from "@/modules/home/navigation";
import { getWorkQueue } from "@/modules/home/work-queue.service";
import type { StaffActor } from "@/modules/identity/actor";
import { WorkQueue } from "./work-queue";

/** Home of staff without reports: what waits for them, and the modules their role opens. */
export async function StaffHome({ actor }: { actor: StaffActor }) {
  const [items, navigation] = await Promise.all([getWorkQueue(actor), staffNavigation(actor)]);
  const modules = navigation.filter((i) => i.module.key !== "dashboard");
  return (
    <>
      <AdminPageHeader title={`Welcome, ${actor.name}`} description={`Signed in as ${actor.roleName}.`} />
      <WorkQueue items={items} />
      {modules.length === 0 ? (
        <EmptyState title="Your role opens no module yet" description="Ask the owner for the permission you need." />
      ) : (
        <section aria-labelledby="modules-heading">
          <h2 id="modules-heading" className="mb-2 font-sans text-sm font-medium tracking-normal text-muted-foreground">Your modules</h2>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {modules.map((i) => (
              <Link key={i.module.key} href={i.href} className="group rounded-xl">
                <Card className="h-full transition-colors group-hover:border-border-strong">
                  <CardHeader className="pb-5">
                    <CardTitle>{i.label}</CardTitle>
                    <CardDescription>{i.module.summary}</CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
