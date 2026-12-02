"use client";

import { useParams } from "next/navigation";

import { ProductCardForm } from "@/components/products/product-card-form";
import { PageHeader } from "@/components/page-header";

export default function EditProductPage() {
  const params = useParams<{ id: string }>();

  return (
    <>
      <PageHeader
        back={{ href: "/dashboard/products", label: "Товары" }}
        title="Редактирование товара"
      />
      <ProductCardForm mode="edit" productId={params.id} />
    </>
  );
}
