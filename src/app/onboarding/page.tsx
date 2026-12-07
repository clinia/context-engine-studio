import { redirect } from "next/navigation";

/** Home shows the first-patient prompt; kept so links to this page still land there. */
export default function OnboardingPage() {
  redirect("/");
}
