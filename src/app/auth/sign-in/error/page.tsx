import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { buttonVariants } from "@/components/ui/button";
import { SIGN_IN_PATH } from "@/core/auth/constants";

export default async function SignInError({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const [{ error }, t] = await Promise.all([searchParams, getTranslations("signInError")]);

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6 text-center">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-medium tracking-tight">{t("title")}</h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
          {error && <p className="text-muted-foreground font-mono text-xs">{error}</p>}
        </div>
        <Link href={SIGN_IN_PATH} className={buttonVariants()}>
          {t("retry")}
        </Link>
      </div>
    </main>
  );
}
