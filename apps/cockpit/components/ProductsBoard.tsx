"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import { legacyBareOpenId } from "@/lib/deepLink";
import {
  PRICING_MODELS,
  PRODUCT_STATUSES,
  type Product,
} from "@/lib/products";

const SEARCH_DEBOUNCE_MS = 250;

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "slug", label: "Slug" },
  { key: "line", label: "Product Line" },
  { key: "status", label: "Status" },
  { key: "price", label: "List Price" },
  { key: "pricing_model", label: "Pricing Model" },
  { key: "updated", label: "Updated" },
  { key: "actions", label: "" },
];

function formatPrice(cents: number | null): string {
  if (cents == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function formatPricingModel(m: string | null): string {
  if (!m) return "—";
  return m
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Products catalog — list + drawer, per (internal agent config)
 * Products is not one of the six CRM entity tables (`lib/api/entityWrite.ts`
 * CRUD_TABLES) — no field-provenance chokepoint, no related/activity/work
 * model — so it opens as a non-entity drawer (OpsRecordDrawer's ProductBody),
 * same convention as marketing assets / skills / permission sets. */
export function ProductsBoard() {
  const drawer = useEntityDrawerOptional();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("active");
  const [productLine, setProductLine] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");

  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newLine, setNewLine] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newModel, setNewModel] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (status !== "all") params.set("status", status);
      if (productLine.trim()) params.set("product_line", productLine.trim());
      if (q) params.set("q", q);
      const qs = params.toString();
      const res = await apiGet<{ products: Product[] }>(
        qs ? `/cockpit/api/products?${qs}` : "/cockpit/api/products",
      );
      setProducts(res.products || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [status, productLine, q]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // T####### — only a legacy BARE `?open=<id>` is this board's own record.
    // A `<table>:<id>` ref belongs to EntityDrawerProvider; re-opening it here
    // as `products` turned `accounts:<id>` into a 404.
    const id = legacyBareOpenId(window.location.search);
    if (id) drawer?.openEntity("products", id);
  }, [drawer]);

  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("products");
  const { active: relActive, filterRows: relFilterRows } = relFilter;

  // The related set is what was asked for, so the board's default "active"
  // slice must not hide a retired product that belongs to it.
  useEffect(() => {
    if (relActive) setStatus("all");
  }, [relActive]);

  const rows = useMemo(
    () => relFilterRows(products, (p) => p.id),
    [products, relFilterRows],
  );

  const productLines = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) if (p.product_line) set.add(p.product_line);
    return [...set].sort();
  }, [products]);

  function openProduct(id: string) {
    drawer?.openEntity("products", id);
  }

  async function createProduct() {
    if (!newName.trim()) {
      setError("name is required");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/products", "POST", {
        name: newName.trim(),
        product_line: newLine.trim() || undefined,
        list_price: newPrice.trim() || undefined,
        pricing_model: newModel || undefined,
      });
      setShowCreate(false);
      setNewName("");
      setNewLine("");
      setNewPrice("");
      setNewModel("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }

  async function toggleStatus(p: Product) {
    const next = p.status === "retired" ? "active" : "retired";
    setError(null);
    setProducts((prev) => prev.map((x) => (x.id === p.id ? { ...x, status: next } : x)));
    try {
      await apiSend(`/cockpit/api/products/${p.id}`, "PATCH", { status: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    }
  }

  const searching = Boolean(q);

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Products</h1>
          <p>
            The product catalog — click a row to open the product drawer.
            Backs deal line items and campaign product links.
          </p>
        </div>
        <div className="tb-spacer" />
        <div className="tb-filters">
          <label className="mirror-search">
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search products…"
              aria-label="Search products"
              autoComplete="off"
              spellCheck={false}
            />
            {searchInput ? (
              <button
                type="button"
                className="mirror-search-clear"
                onClick={() => {
                  setSearchInput("");
                  setQ("");
                }}
                aria-label="Clear search"
              >
                ×
              </button>
            ) : null}
          </label>
          <div className="tb-fld">
            <label htmlFor="pb-status">Status</label>
            <select
              id="pb-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">All</option>
              {PRODUCT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="pb-line">Product line</label>
            <input
              id="pb-line"
              list="pb-line-options"
              type="text"
              value={productLine}
              onChange={(e) => setProductLine(e.target.value)}
              placeholder="All lines"
            />
            <datalist id="pb-line-options">
              {productLines.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setShowCreate((v) => !v)}
        >
          {showCreate ? "Cancel" : "+ New product"}
        </button>
      </div>

      {showCreate ? (
        <div className="mirror-controls" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
          <label>
            Name{" "}
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. DQ360 Assessment"
            />
          </label>
          <label>
            Product line{" "}
            <input
              type="text"
              value={newLine}
              onChange={(e) => setNewLine(e.target.value)}
              placeholder="optional"
            />
          </label>
          <label>
            List price ($){" "}
            <input
              type="text"
              inputMode="decimal"
              value={newPrice}
              onChange={(e) => setNewPrice(e.target.value)}
              placeholder="optional"
            />
          </label>
          <label>
            Pricing model{" "}
            <select value={newModel} onChange={(e) => setNewModel(e.target.value)}>
              <option value="">—</option>
              {PRICING_MODELS.map((m) => (
                <option key={m} value={m}>
                  {formatPricingModel(m)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-primary"
            disabled={creating}
            onClick={() => void createProduct()}
          >
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
      ) : null}

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={rows.length} noun="Products" />

      {loading ? (
        <div className="empty">Loading products…</div>
      ) : (
        <DataTable
          columns={COLUMNS}
          empty={
            searching ? `No products match “${q}”.` : "No products in this filter."
          }
        >
          {rows.length === 0
            ? undefined
            : rows.map((p) => (
                <tr key={p.id} className="row-clickable" onClick={() => openProduct(p.id)}>
                  <td>
                    <NameButton onOpen={() => openProduct(p.id)}>{p.name}</NameButton>
                  </td>
                  <td>{p.slug || "—"}</td>
                  <td>{p.product_line || "—"}</td>
                  <td>
                    <span className={`chip chip-${p.status === "active" ? "ok" : "off"}`}>
                      {p.status}
                    </span>
                  </td>
                  <td>{formatPrice(p.list_price_cents)}</td>
                  <td>{formatPricingModel(p.pricing_model)}</td>
                  <td>
                    {p.updated_at ? new Date(p.updated_at).toLocaleDateString() : "—"}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openProduct(p.id)}
                      more={[
                        {
                          label: p.status === "retired" ? "Reactivate" : "Retire",
                          onClick: () => void toggleStatus(p),
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}
    </div>
  );
}
