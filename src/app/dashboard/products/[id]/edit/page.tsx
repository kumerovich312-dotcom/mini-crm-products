"use client";

import { useParams } from "next/navigation";

import { ProductCardForm } from "@/components/products/product-card-form";

export default function EditProductPage() {
  const params = useParams<{ id: string }>();

  // The card draws its own bar (name, status, Save). key: the ‹ › arrows and "Дублировать"
  // open another product on the same route, and it starts from a clean card.
  return <ProductCardForm key={params.id} mode="edit" productId={params.id} />;
}
