import { ProductCardForm } from "@/components/products/product-card-form";

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  // "Add product" on the categories page opens the form with that category already chosen.
  const { category } = await searchParams;

  // The card draws its own bar (name, status, Save).
  return <ProductCardForm mode="new" initialCategoryId={typeof category === "string" ? category : undefined} />;
}
