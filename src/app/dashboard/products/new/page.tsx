import { ProductCardForm } from "@/components/products/product-card-form";

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string; kind?: string }> }) {
  // "Add product" on the categories page opens the form with that category already chosen;
  // «Услуга» in the list of products opens it as a service.
  const { category, kind } = await searchParams;

  // The card draws its own bar (name, status, Save).
  return (
    <ProductCardForm
      mode="new"
      initialCategoryId={typeof category === "string" ? category : undefined}
      initialKind={kind === "service" ? "service" : undefined}
    />
  );
}
