import { AdminPageHeader } from "@/components/admin/page-header";
import { Alert } from "@/components/ui/display";

/** Shown by pages whose tables do not exist yet (src/modules/features/schema-ready.ts). */
export function MigrationPending({ title }: { title: string }) {
  return (
    <>
      <AdminPageHeader title={title} />
      <Alert tone="warning" title="Not available yet">This page needs a database update that has not been applied. Nothing is lost; it opens once the update is in place.</Alert>
    </>
  );
}
