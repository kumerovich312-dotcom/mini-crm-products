import { ProductCardForm } from "@/components/products/product-card-form";
import { PageHeader } from "@/components/page-header";

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  // "Add product" on the categories page opens the form with that category already chosen.
  const { category } = await searchParams;

  return (
    <>
      <PageHeader
        badge="Новый товар"
        title="Добавить товар"
        description="Создание карточки товара с фото, видео, ценой, остатком, дополнительными полями и keywords."
      />
      <ProductCardForm mode="new" initialCategoryId={typeof category === "string" ? category : undefined} />
    </>
  );
}
