import type { Metadata } from "next";
import { Suspense } from "react";
import { ChangePasswordForm } from "@/components/auth/password-fields";
import { Card, CardContent, CardHeader, CardTitle, Skeleton } from "@/components/ui/display";
import { normalizeBdMobile } from "@/lib/phone";
import { ActionForm } from "@/components/admin/action-form";
import { getBusinessId } from "@/modules/business/context";
import { getMarketingPreferences } from "@/modules/crm/consent-self";
import { requireCustomer } from "@/modules/identity/session";
import { changeCustomerPasswordAction, saveMarketingPreferencesAction } from "../actions";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Profile" };

async function Profile() {
  const user = await requireCustomer("/account/profile");
  const phone = user.phone ? normalizeBdMobile(user.phone) : null;
  const prefs = await getMarketingPreferences(await getBusinessId(), user.id);
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-muted-foreground">Email: {user.email}</p>
          <ProfileForm name={user.name} phone={phone?.ok ? phone.national : ""} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Change password</CardTitle>
        </CardHeader>
        <CardContent>
          <ChangePasswordForm action={changeCustomerPasswordAction} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Offers and news</CardTitle>
        </CardHeader>
        <CardContent>
          {prefs ? (
            <ActionForm
              action={saveMarketingPreferencesAction}
              submitLabel="Save preferences"
              fields={[
                { kind: "checkbox", name: "SMS", label: "Send me offers by SMS", defaultChecked: prefs.SMS },
                { kind: "checkbox", name: "EMAIL", label: "Send me offers by email", defaultChecked: prefs.EMAIL },
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">You can choose how we contact you with offers after your first order.</p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Off unless you switch it on. Order updates are not affected. We do not send marketing messages yet.</p>
        </CardContent>
      </Card>
    </div>
  );
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<Skeleton className="h-80 w-full rounded-xl" />}>
      <Profile />
    </Suspense>
  );
}
