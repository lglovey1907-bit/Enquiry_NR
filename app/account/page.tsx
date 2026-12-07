import Header from "@/components/Header";
import ChangePassword from "@/components/ChangePassword";
import { requireApproved } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const { profile } = await requireApproved();
  return (
    <>
      <Header profile={profile} />
      <main className="wrap">
        <div>
          <h1>Your account</h1>
          <p className="lede">Change the password you use to sign in.</p>
        </div>
        <ChangePassword email={profile.email} />
      </main>
    </>
  );
}
