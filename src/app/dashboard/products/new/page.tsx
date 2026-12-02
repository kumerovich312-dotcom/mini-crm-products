import { ProductCardForm } from "@/components/products/product-card-form";
import { PageHeader } from "@/components/page-header";

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  // "Add product" on the categories page opens the form with that category already chosen.
  const { category } = await searchParams;

  return (
    <>
      <PageHeader
        back={{ href: "/dashboard/products", label: "Товары" }}
        title="Новый товар"
      />
      <ProductCardForm mode="new" initialCategoryId={typeof category === "string" ? category : undefined} />
    </>
  );
}
