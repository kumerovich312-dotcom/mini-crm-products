"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ChevronRight, ConciergeBell, Folder, LayoutGrid, List, PackageSearch, Plus, ScanBarcode, type LucideIcon } from "lucide-react";

import { PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { PosCategory, PosProduct, PosVariant } from "@/modules/pos/types";

import { fmt, freeAt, freeElsewhere, initialsOf, plural, qty } from "./logic";

// The goods on the left of the sale screen: tiles, a list or categories; «Только сканер» hides them.
// A tap puts the goods in the receipt; goods with sizes ask for the size first.

export type CatalogView = "tiles" | "list" | "cats" | "scan";

const VIEW_KEY = "kassa.view";
const STOCK_KEY = "kassa.inStock";
const PAGE = 60;
/** Goods without a category, or in one the till does not know. */
const NONE = "none";

const VIEWS: Array<{ id: CatalogView; label: string; icon: LucideIcon }> = [
  { id: "tiles", label: "Плитка", icon: LayoutGrid },
  { id: "list", label: "Список", icon: List },
  { id: "cats", label: "Категории", icon: Folder },
  { id: "scan", label: "Только сканер", icon: ScanBarcode },
];

/** How this computer shows the goods: each till keeps its own choice. */
export function useCatalogView() {
  const [view, setView] = useState<CatalogView>(() => {
    const saved = typeof window === "undefined" ? null : window.localStorage.getItem(VIEW_KEY);
    return VIEWS.some((entry) => entry.id === saved) ? (saved as CatalogView) : "tiles";
  });
  const choose = useCallback((next: CatalogView) => {
    setView(next);
    window.localStorage.setItem(VIEW_KEY, next);
  }, []);
  return [view, choose] as const;
}

export function ViewSwitch({ value, onChange }: { value: CatalogView; onChange: (value: CatalogView) => void }) {
  return (
    <div role="radiogroup" aria-label="Как показывать товары" className="flex shrink-0 gap-0.5 rounded-xl bg-slate-200/70 p-1">
      {VIEWS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          title={label}
          onClick={() => onChange(id)}
          className={cn(
            "inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-slate-600 transition-colors hover:text-foreground roomy:h-11 roomy:flex-none",
            value === id && "bg-white text-blue-700 shadow-sm hover:text-blue-700",
          )}
        >
          <Icon className="size-4" />
          {/* The names fit next to the search field only in a wide pane. */}
          <span className="hidden [@container(min-width:900px)]:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

// The list of goods: picture, name, price and «+» in a narrow pane; from 700 px of the pane the variants and the stock
// get columns of their own (in less, the name had no room left next to them).
const LIST_COLUMNS =
  "grid-cols-[44px_minmax(0,1fr)_auto_40px] [@container(min-width:700px)]:grid-cols-[44px_minmax(0,1fr)_minmax(0,260px)_76px_92px_40px]";

type Tree = {
  byId: Map<string, PosCategory>;
  children: Map<string | null, PosCategory[]>;
};

function buildTree(categories: PosCategory[]): Tree {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const children = new Map<string | null, PosCategory[]>();
  for (const category of categories) {
    const parent = category.parentId && byId.has(category.parentId) ? category.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), category]);
  }
  return { byId, children };
}

/** The category and its parents, the top one first. */
function pathOf(id: string | null, tree: Tree): PosCategory[] {
  const path: PosCategory[] = [];
  let current = id ? tree.byId.get(id) : undefined;
  while (current && path.length < 5) {
    path.unshift(current);
    current = current.parentId ? tree.byId.get(current.parentId) : undefined;
  }
  return path;
}

/** The product's category and all above it: the product counts in each of them. */
function chainOf(product: PosProduct, tree: Tree): string[] {
  if (!product.categoryId || !tree.byId.has(product.categoryId)) return [NONE];
  return pathOf(product.categoryId, tree).map((category) => category.id);
}

/** The chip «Услуги»: every service, whatever its category. */
const SERVICES = "__services";

const stockOf = (product: PosProduct, point: string) => ({
  here: product.variants.reduce((sum, variant) => sum + Math.max(0, freeAt(variant, point)), 0),
  elsewhere: product.variants.reduce((sum, variant) => sum + freeElsewhere(variant, point), 0),
});

const PASTELS = ["bg-blue-100", "bg-pink-100", "bg-orange-100", "bg-emerald-100", "bg-violet-100", "bg-sky-100", "bg-amber-100"];
function pastel(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PASTELS[hash % PASTELS.length];
}

function priceText(product: PosProduct) {
  if (product.priceAtSale) return "цена при продаже";
  const prices = product.variants.map((variant) => variant.price);
  const low = Math.min(...prices);
  return low === Math.max(...prices) ? fmt(low) : `от ${fmt(low)}`;
}

/** «36–41» on a tile: the first and the last size. Colours and other long options — «3 варианта». */
function sizeRange(product: PosProduct): string | null {
  const count = product.variants.length;
  if (count < 2) return null;
  const first = [...new Set(product.variants.map((variant) => variant.label.split(" / ")[0].trim()).filter(Boolean))];
  if (first.length >= 2 && first.every((part) => part.length <= 4)) return `${first[0]}–${first[first.length - 1]}`;
  return `${count} ${plural(count, "вариант", "варианта", "вариантов")}`;
}

export function CatalogPanel({
  view,
  products,
  categories,
  point,
  cart,
  onAdd,
}: {
  view: Exclude<CatalogView, "scan">;
  products: PosProduct[];
  categories: PosCategory[];
  point: string;
  /** Pieces in the receipt by variant. */
  cart: Map<string, number>;
  onAdd: (product: PosProduct, variant: PosVariant) => void;
}) {
  const tree = useMemo(() => buildTree(categories), [categories]);
  const [selected, setSelected] = useState<string | null>(null);
  const [inStock, setInStock] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(STOCK_KEY) === "1");
  const [limit, setLimit] = useState(PAGE);

  // A category deleted in the system while it was open: back to all goods.
  useEffect(() => {
    if (selected && selected !== NONE && selected !== SERVICES && !tree.byId.has(selected)) setSelected(null);
  }, [selected, tree]);
  useEffect(() => setLimit(PAGE), [selected, inStock, view]);

  const chains = useMemo(() => new Map(products.map((product) => [product.id, chainOf(product, tree)])), [products, tree]);
  // A service is always there to sell: «Только в наличии» keeps it.
  const visible = useMemo(() => (inStock ? products.filter((product) => product.service || stockOf(product, point).here > 0) : products), [inStock, point, products]);
  const serviceCount = useMemo(() => visible.filter((product) => product.service).length, [visible]);
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const product of visible) for (const id of chains.get(product.id) ?? []) map.set(id, (map.get(id) ?? 0) + 1);
    return map;
  }, [chains, visible]);
  const productCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const product of products) map.set(product.id, product.variants.reduce((sum, variant) => sum + (cart.get(variant.id) ?? 0), 0));
    return map;
  }, [cart, products]);

  const toggleStock = (next: boolean) => {
    setInStock(next);
    window.localStorage.setItem(STOCK_KEY, next ? "1" : "0");
  };

  const tileProps = { point, cart, productCount, onAdd };
  const stockBox = <StockCheck checked={inStock} onChange={toggleStock} />;

  if (view === "cats" && tree.byId.size > 0 && selected !== SERVICES) {
    const path = selected && selected !== NONE ? pathOf(selected, tree) : [];
    const subs = selected === NONE ? [] : (tree.children.get(selected) ?? []).filter((category) => (counts.get(category.id) ?? 0) > 0);
    const own = selected === null ? [] : visible.filter((product) => (chains.get(product.id) ?? [])[(chains.get(product.id) ?? []).length - 1] === selected);
    const noneCount = selected === null ? (counts.get(NONE) ?? 0) : 0;
    return (
      <div className="flex flex-col gap-3 till:min-h-0 till:flex-1">
        <div className="flex min-h-[34px] items-center gap-3">
          <nav aria-label="Категории" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
            <button type="button" onClick={() => setSelected(null)} className={cn("rounded-md px-1.5 py-0.5 hover:bg-slate-200/60", selected === null ? "font-semibold" : "text-primary")}>
              Все категории
            </button>
            {(selected === NONE ? [{ id: NONE, name: "Без категории" }] : path).map((category, index, all) => (
              <span key={category.id} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3.5 text-slate-400" />
                <button
                  type="button"
                  onClick={() => setSelected(category.id)}
                  className={cn("rounded-md px-1.5 py-0.5 hover:bg-slate-200/60", index === all.length - 1 ? "font-semibold" : "text-primary")}
                >
                  {category.name}
                </button>
              </span>
            ))}
          </nav>
          {stockBox}
        </div>
        <Scroll>
          {subs.length > 0 || noneCount > 0 ? (
            <div className="grid grid-cols-2 gap-2.5 roomy:grid-cols-[repeat(auto-fill,minmax(190px,1fr))] roomy:gap-3">
              {subs.map((category) => (
                <CategoryTile
                  key={category.id}
                  name={category.name}
                  count={counts.get(category.id) ?? 0}
                  sample={sampleOf(visible, chains, category.id)}
                  onOpen={() => setSelected(category.id)}
                />
              ))}
              {noneCount > 0 ? <CategoryTile name="Без категории" count={noneCount} sample={sampleOf(visible, chains, NONE)} onOpen={() => setSelected(NONE)} /> : null}
            </div>
          ) : null}
          {own.length > 0 ? (
            <>
              {subs.length > 0 ? <p className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Товары в «{path[path.length - 1]?.name}»</p> : null}
              <Tiles products={own.slice(0, limit)} {...tileProps} />
              <More shown={Math.min(limit, own.length)} total={own.length} onMore={() => setLimit(limit + PAGE)} />
            </>
          ) : null}
          {subs.length === 0 && own.length === 0 && noneCount === 0 ? <Empty inStock={inStock} /> : null}
        </Scroll>
      </div>
    );
  }

  const shown =
    selected === null
      ? visible
      : selected === SERVICES
        ? visible.filter((product) => product.service)
        : visible.filter((product) => (chains.get(product.id) ?? []).includes(selected));
  const tops = (tree.children.get(null) ?? []).filter((category) => (counts.get(category.id) ?? 0) > 0);
  const current = selected && selected !== NONE && selected !== SERVICES ? tree.byId.get(selected) : undefined;
  // The second row: what is inside the chosen category (or next to it, when it has nothing inside).
  const anchor = current && (tree.children.get(current.id)?.length ?? 0) > 0 ? current : current?.parentId ? tree.byId.get(current.parentId) : undefined;
  const subs = anchor ? (tree.children.get(anchor.id) ?? []).filter((category) => (counts.get(category.id) ?? 0) > 0) : [];
  const top = pathOf(selected === NONE || selected === SERVICES ? null : selected, tree)[0]?.id ?? selected;

  return (
    <div className="flex flex-col gap-2.5 till:min-h-0 till:flex-1">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none]">
          <Chip active={selected === null} count={visible.length} onClick={() => setSelected(null)}>
            Все
          </Chip>
          {tops.map((category) => (
            <Chip key={category.id} active={top === category.id} count={counts.get(category.id) ?? 0} onClick={() => setSelected(category.id)}>
              {category.name}
            </Chip>
          ))}
          {(counts.get(NONE) ?? 0) > 0 && tops.length > 0 ? (
            <Chip active={selected === NONE} count={counts.get(NONE) ?? 0} onClick={() => setSelected(NONE)}>
              Без категории
            </Chip>
          ) : null}
          {serviceCount > 0 ? (
            <Chip service active={selected === SERVICES} count={serviceCount} onClick={() => setSelected(SERVICES)}>
              Услуги
            </Chip>
          ) : null}
        </div>
        {stockBox}
      </div>
      {anchor && subs.length > 0 ? (
        <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
          <Chip small active={selected === anchor.id} count={counts.get(anchor.id) ?? 0} onClick={() => setSelected(anchor.id)}>
            Все в «{anchor.name}»
          </Chip>
          {subs.map((category) => (
            <Chip key={category.id} small active={selected === category.id} count={counts.get(category.id) ?? 0} onClick={() => setSelected(category.id)}>
              {category.name}
            </Chip>
          ))}
        </div>
      ) : null}
      <Scroll>
        {shown.length === 0 ? (
          <Empty inStock={inStock} />
        ) : view === "list" ? (
          <div className="overflow-hidden rounded-2xl border bg-white shadow-sm">
            <div className={cn("grid h-9 items-center gap-3 border-b bg-slate-50 px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground", LIST_COLUMNS)}>
              <span />
              <span>Товар</span>
              <span className="hidden [@container(min-width:700px)]:block">Варианты</span>
              <span className="hidden text-right [@container(min-width:700px)]:block">На точке</span>
              <span className="text-right">Цена</span>
              <span />
            </div>
            {shown.slice(0, limit).map((product) => (
              <ListRow key={product.id} product={product} {...tileProps} />
            ))}
          </div>
        ) : (
          <Tiles products={shown.slice(0, limit)} {...tileProps} />
        )}
        <More shown={Math.min(limit, shown.length)} total={shown.length} onMore={() => setLimit(limit + PAGE)} />
      </Scroll>
    </div>
  );
}

/** Up to four goods of the category for its picture: those with photos first. */
function sampleOf(products: PosProduct[], chains: Map<string, string[]>, id: string): PosProduct[] {
  const inside = products.filter((product) => (chains.get(product.id) ?? []).includes(id));
  return [...inside.filter((product) => product.image), ...inside.filter((product) => !product.image)].slice(0, 4);
}

function Scroll({ children }: { children: React.ReactNode }) {
  return <div className="-mx-1 px-1 pb-3 till:min-h-0 till:flex-1 till:overflow-y-auto">{children}</div>;
}

function StockCheck({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-[13px] text-slate-700">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-4 accent-primary" />
      <span className="roomy:hidden">В наличии</span>
      <span className="hidden roomy:inline">Только в наличии</span>
    </label>
  );
}

function Chip({
  active,
  count,
  small,
  service,
  onClick,
  children,
}: {
  active: boolean;
  count: number;
  small?: boolean;
  /** «Услуги»: violet, apart from the categories. */
  service?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-medium transition-colors",
        small ? "h-8 px-3 text-[13px]" : "h-[34px] px-3.5 text-sm",
        active
          ? service
            ? "border-violet-600 bg-violet-600 text-white"
            : "border-primary bg-primary text-white"
          : service
            ? "border-violet-200 bg-white text-violet-700 hover:bg-violet-50"
            : "bg-white hover:bg-slate-50",
      )}
    >
      {children}
      <small className={cn("text-xs", active ? (service ? "text-violet-100" : "text-blue-100") : service ? "text-violet-400" : "text-slate-400")}>{count}</small>
    </button>
  );
}

function Empty({ inStock }: { inStock: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed bg-white px-6 py-14 text-center">
      <PackageSearch className="size-8 text-slate-300" />
      <p className="font-medium">{inStock ? "В наличии здесь ничего нет" : "Товаров нет"}</p>
      <p className="text-sm text-muted-foreground">
        {inStock ? "Снимите галочку «Только в наличии», чтобы увидеть всё." : "Товары добавляют в системе, в разделе «Товары»."}
      </p>
    </div>
  );
}

function More({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <div className="flex justify-center pt-3">
      <button type="button" onClick={onMore} className="h-10 rounded-xl border bg-white px-5 text-sm font-medium shadow-sm hover:bg-slate-50">
        Показать ещё · {qty(shown)} из {qty(total)}
      </button>
    </div>
  );
}

type TileProps = {
  point: string;
  cart: Map<string, number>;
  productCount: Map<string, number>;
  onAdd: (product: PosProduct, variant: PosVariant) => void;
};

function Tiles({ products, ...props }: TileProps & { products: PosProduct[] }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-2.5">
      {products.map((product) => (
        <ProductTile key={product.id} product={product} {...props} />
      ))}
    </div>
  );
}

function StockText({ product, point }: { product: PosProduct; point: string }) {
  const { here, elsewhere } = stockOf(product, point);
  if (product.service) return <span className="whitespace-nowrap text-xs font-medium text-violet-700">услуга</span>;
  if (here > 0) return <span className={cn("whitespace-nowrap text-xs font-medium", here <= 3 ? "text-amber-700" : "text-emerald-600")}>{qty(here)} шт</span>;
  if (elsewhere > 0)
    return (
      <span className="whitespace-nowrap text-xs font-semibold text-amber-700" title="Здесь нет, есть на другой точке">
        склад {qty(elsewhere)}
      </span>
    );
  return <span className="whitespace-nowrap text-xs font-medium text-red-600">нет</span>;
}

function Picture({ product, className }: { product: PosProduct; className: string }) {
  return product.image ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={product.image} alt="" loading="lazy" className={cn("object-cover", className)} />
  ) : product.service ? (
    <span className={cn("flex items-center justify-center bg-violet-50 text-violet-500", className)}>
      <ConciergeBell className="size-[1.25em]" />
    </span>
  ) : (
    <span className={cn("flex items-center justify-center font-bold text-slate-900/30", pastel(product.name), className)}>{initialsOf(product.name)}</span>
  );
}

function ProductTile({ product, point, cart, productCount, onAdd }: TileProps & { product: PosProduct }) {
  const [open, setOpen] = useState(false);
  const multi = product.variants.length > 1;
  const { here, elsewhere } = stockOf(product, point);
  const inCart = productCount.get(product.id) ?? 0;
  const sizes = sizeRange(product);
  return (
    <VariantPicker product={product} point={point} cart={cart} open={open} onOpenChange={setOpen} onAdd={onAdd}>
      <button
        type="button"
        onClick={() => (multi ? setOpen(!open) : onAdd(product, product.variants[0]))}
        className={cn(
          "relative flex flex-col overflow-hidden rounded-[14px] border bg-white text-left shadow-sm transition hover:border-primary/50 hover:shadow-md active:scale-[0.98]",
          !product.service && here <= 0 && elsewhere <= 0 && "opacity-60",
          inCart > 0 && "border-primary/60",
          open && "border-primary ring-2 ring-blue-100",
        )}
      >
        <span className="relative block h-[104px]">
          <Picture product={product} className="size-full text-2xl" />
          {sizes ? <span className="absolute left-2 top-2 max-w-[70%] truncate rounded-md bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">{sizes}</span> : null}
          {product.priceAtSale ? <span className="absolute left-2 top-2 rounded-md bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-violet-700">услуга</span> : null}
          {inCart > 0 ? (
            <span className="absolute right-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-white shadow-[0_2px_6px_rgba(37,99,235,.35)]">
              {qty(inCart)}
            </span>
          ) : null}
        </span>
        <span className="flex flex-1 flex-col gap-1 px-2.5 pb-2.5 pt-2">
          <span className="line-clamp-2 h-[35px] text-[13.5px] font-medium leading-[1.3]">{product.name}</span>
          <span className="mt-auto flex items-baseline justify-between gap-1.5">
            <b className={cn("whitespace-nowrap tabular-nums", product.priceAtSale ? "text-xs font-semibold text-muted-foreground" : "text-[15px]")}>{priceText(product)}</b>
            {/* «цена при продаже» takes the row: the tag is on the picture then. */}
            {product.priceAtSale ? null : <StockText product={product} point={point} />}
          </span>
        </span>
      </button>
    </VariantPicker>
  );
}

function ListRow({ product, point, cart, productCount, onAdd }: TileProps & { product: PosProduct }) {
  const [open, setOpen] = useState(false);
  const multi = product.variants.length > 1;
  const { here, elsewhere } = stockOf(product, point);
  const inCart = productCount.get(product.id) ?? 0;
  const pick = () => (multi ? setOpen(!open) : onAdd(product, product.variants[0]));
  const chips = product.variants.slice(0, 8);
  return (
    <VariantPicker product={product} point={point} cart={cart} open={open} onOpenChange={setOpen} onAdd={onAdd} align="end">
      <div
        className={cn(
          "grid min-h-[58px] items-center gap-3 border-b px-3 py-2 last:border-b-0",
          LIST_COLUMNS,
          !product.service && here <= 0 && elsewhere <= 0 && "opacity-60",
          open && "bg-blue-50/60",
        )}
      >
        <button type="button" onClick={pick} className="relative" aria-label={`В чек: ${product.name}`}>
          <Picture product={product} className="size-11 rounded-lg border text-sm" />
          {inCart > 0 ? (
            <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-white">{qty(inCart)}</span>
          ) : null}
        </button>
        <button type="button" onClick={pick} className="min-w-0 text-left">
          <b className="block truncate font-medium">{product.name}</b>
          <small className="block truncate text-xs text-muted-foreground">
            <span className="font-mono">{product.sku}</span>
            {/* A narrow pane has no stock column: the stock goes under the name. */}
            <span className="[@container(min-width:700px)]:hidden">
              {" · "}
              <StockText product={product} point={point} />
            </span>
          </small>
        </button>
        <div className="hidden flex-wrap gap-1 [@container(min-width:700px)]:flex">
          {multi
            ? chips.map((variant) => {
                const free = freeAt(variant, point);
                return (
                  <button
                    key={variant.id}
                    type="button"
                    title={`${variant.label || variant.sku} · ${free > 0 ? `на точке ${qty(free)}` : "здесь нет"}`}
                    onClick={() => onAdd(product, variant)}
                    className={cn(
                      "inline-flex h-[26px] min-w-[30px] max-w-[96px] items-center justify-center truncate rounded-md border px-1.5 text-xs font-semibold hover:border-primary hover:bg-blue-50",
                      free <= 0 && "border-dashed text-slate-400",
                      (cart.get(variant.id) ?? 0) > 0 && "border-primary bg-blue-50 text-blue-700",
                    )}
                  >
                    {variant.label.split(" / ")[0] || variant.sku}
                  </button>
                );
              })
            : null}
          {multi && product.variants.length > chips.length ? (
            <button type="button" onClick={() => setOpen(true)} className="h-[26px] rounded-md px-1.5 text-xs font-medium text-primary hover:bg-blue-50">
              ещё {product.variants.length - chips.length}
            </button>
          ) : null}
        </div>
        <span className="hidden text-right [@container(min-width:700px)]:block">
          <StockText product={product} point={point} />
        </span>
        <b className={cn("text-right tabular-nums", product.priceAtSale ? "text-[11px] font-semibold leading-tight text-muted-foreground" : "whitespace-nowrap")}>{priceText(product)}</b>
        <button type="button" onClick={pick} aria-label="В чек" className="flex size-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100">
          <Plus className="size-4" />
        </button>
      </div>
    </VariantPicker>
  );
}

/** The sizes of the goods: a tap puts that one in the receipt. Dashed — none here. */
function VariantPicker({
  product,
  point,
  cart,
  open,
  onOpenChange,
  onAdd,
  align = "start",
  children,
}: {
  product: PosProduct;
  point: string;
  cart: Map<string, number>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (product: PosProduct, variant: PosVariant) => void;
  align?: "start" | "end";
  children: React.ReactNode;
}) {
  if (product.variants.length < 2) return <>{children}</>;
  const prices = new Set(product.variants.map((variant) => variant.price));
  const wide = product.variants.some((variant) => variant.label.length > 6);
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Anchor asChild>{children}</PopoverPrimitive.Anchor>
      {/* The search keeps the focus for the scanner: the till puts it back after a tap. */}
      <PopoverContent align={align} className="w-[340px] max-w-[calc(100vw-1.5rem)] p-3" onCloseAutoFocus={(event) => event.preventDefault()}>
        <b className="block truncate text-sm">{product.name}</b>
        <p className="mb-2.5 mt-0.5 text-xs text-muted-foreground">Выберите вариант · пунктиром — здесь нет</p>
        <div className={cn("grid gap-1.5", wide ? "grid-cols-2" : "grid-cols-4")}>
          {product.variants.map((variant) => {
            const here = freeAt(variant, point);
            const elsewhere = freeElsewhere(variant, point);
            const inCart = cart.get(variant.id) ?? 0;
            return (
              <button
                key={variant.id}
                type="button"
                title={variant.sku}
                onClick={() => {
                  onAdd(product, variant);
                  onOpenChange(false);
                }}
                className={cn(
                  "relative flex flex-col items-center rounded-[10px] border px-1 py-1.5 leading-tight hover:border-primary hover:bg-blue-50",
                  here <= 0 && "border-dashed",
                  inCart > 0 && "border-primary bg-blue-50",
                )}
              >
                <b className={cn("max-w-full truncate text-sm", here <= 0 && "text-slate-400")}>{variant.label || variant.sku}</b>
                <small className={cn("text-[11px]", here > 0 ? "text-muted-foreground" : elsewhere > 0 ? "font-semibold text-amber-700" : "text-red-500")}>
                  {here > 0 ? `${qty(here)} шт` : elsewhere > 0 ? `склад ${qty(elsewhere)}` : "нет"}
                </small>
                {prices.size > 1 ? <small className="text-[10px] font-medium tabular-nums text-slate-600">{fmt(variant.price)}</small> : null}
                {inCart > 0 ? (
                  <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-white">
                    {qty(inCart)}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </PopoverPrimitive.Root>
  );
}

function CategoryTile({ name, count, sample, onOpen }: { name: string; count: number; sample: PosProduct[]; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex flex-col gap-2.5 rounded-2xl border bg-white p-3.5 text-left shadow-sm transition hover:border-primary/50 hover:shadow-md">
      <span className="grid h-24 grid-cols-2 grid-rows-2 gap-1">
        {[0, 1, 2, 3].map((index) =>
          sample[index] ? (
            <Picture key={index} product={sample[index]} className="size-full min-h-0 overflow-hidden rounded-lg text-sm" />
          ) : (
            <span key={index} className="rounded-lg bg-slate-100" />
          ),
        )}
      </span>
      <span className="flex items-center justify-between gap-2 text-[15px] font-semibold">
        <span className="truncate">{name}</span>
        <ChevronRight className="size-4 shrink-0 text-slate-400" />
      </span>
      <small className="-mt-1.5 text-xs text-muted-foreground">
        {qty(count)} {plural(count, "товар", "товара", "товаров")}
      </small>
    </button>
  );
}
