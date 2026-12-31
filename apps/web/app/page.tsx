import { redirect } from "next/navigation";
import { requireUser } from "../lib/session";

/** Home is what is waiting on you. */
export default async function Home() {
  await requireUser();
  redirect("/decisions");
}
