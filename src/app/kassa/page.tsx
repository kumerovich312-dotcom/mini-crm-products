import { KassaRoot } from "@/components/kassa/kassa-root";

/**
 * The till: opened on the shop computer, bound to a till by an owner or admin; sellers log in by phone.
 * The same page with «?screen=customer» is the customer display, a second window of the till.
 */
export default function KassaPage() {
  return <KassaRoot />;
}
