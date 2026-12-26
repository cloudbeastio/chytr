"use client";

import { useCallback, useEffect, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet, apiSend } from "@/lib/api/client";
import { centsToDollars, type DealLineItem, type Product } from "@/lib/products";

function formatCents(cents: number | null): string {
  if (cents == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

type DraftItem = {
  productId: string;
  name: string;
  quantity: string;
  unitAmount: string;
};

const EMPTY_DRAFT: DraftItem = { productId: "", name: "", quantity: "1", unitAmount: "" };

/**
 * Deal drawer — Line Items section (T#######). No existing editable sub-list
 * precedent on the deal drawer to extend, so this stays minimal per the task
 * brief: a table + an add row, writing directly through
 * /cockpit/api/deals/:id/line-items (same DB-direct-under-session-JWT
 * discipline as everything else in lib/products.ts — this is NOT one of the
 * apply_field_write CRUD tables).
 */
export function DealLineItemsPanel({ dealId }: { dealId: string }) {
  const [items, setItems] = useState<DealLineItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<DraftItem>(EMPTY_DRAFT);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<DraftItem>(EMPTY_DRAFT);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [itemsRes, productsRes] = await Promise.all([
        apiGet<{ line_items: DealLineItem[] }>(
          `/cockpit/api/deals/${dealId}/line-items`,
        ),
        apiGet<{ products: Product[] }>("/cockpit/api/products?status=active"),
      ]);
      setItems(itemsRes.line_items || []);
      setProducts(productsRes.products || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [dealId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(load);

  function applyProductToDraft(
    productId: string,
    set: (d: DraftItem) => void,
    current: DraftItem,
  ) {
    const product = products.find((p) => p.id === productId);
    set({
      ...current,
      productId,
      name: current.name.trim() ? current.name : product?.name || current.name,
      unitAmount:
        !current.unitAmount && product?.list_price_cents != null
          ? String(centsToDollars(product.list_price_cents))
          : current.unitAmount,
    });
  }

  async function addItem() {
    if (!draft.name.trim()) {
      setError("name is required");
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/deals/${dealId}/line-items`, "POST", {
        product_id: draft.productId || undefined,
        name: draft.name.trim(),
        quantity: Number(draft.quantity) || 1,
        unit_amount: draft.unitAmount || undefined,
      });
      setDraft(EMPTY_DRAFT);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  function beginEdit(item: DealLineItem) {
    setEditingId(item.id);
    setEditDraft({
      productId: item.product_id || "",
      name: item.name,
      quantity: String(item.quantity),
      unitAmount: centsToDollars(item.unit_amount_cents)?.toString() ?? "",
    });
  }

  async function saveEdit(id: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/deals/${dealId}/line-items/${id}`, "PATCH", {
        product_id: editDraft.productId || null,
        name: editDraft.name.trim(),
        quantity: Number(editDraft.quantity) || 1,
        unit_amount: editDraft.unitAmount || null,
      });
      setEditingId(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(id: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/deals/${dealId}/line-items/${id}`, "DELETE");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const total = items.reduce((sum, it) => {
    if (it.unit_amount_cents == null) return sum;
    return sum + it.unit_amount_cents * it.quantity;
  }, 0);

  return (
    <section className="drawer-section">
      <h3>Line Items</h3>
      {error ? <div className="error">{error}</div> : null}
      {loading ? (
        <p className="task-desc">Fetching line items…</p>
      ) : (
        <table className="data-table" style={{ marginTop: "0.5rem" }}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Product</th>
              <th>Qty</th>
              <th>Unit price</th>
              <th>Total</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} className="task-desc">
                  No line items yet.
                </td>
              </tr>
            ) : (
              items.map((it) =>
                editingId === it.id ? (
                  <tr key={it.id}>
                    <td>
                      <input
                        type="text"
                        value={editDraft.name}
                        onChange={(e) =>
                          setEditDraft((d) => ({ ...d, name: e.target.value }))
                        }
                      />
                    </td>
                    <td>
                      <select
                        value={editDraft.productId}
                        onChange={(e) =>
                          applyProductToDraft(e.target.value, setEditDraft, editDraft)
                        }
                      >
                        <option value="">—</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        min="0.01"
                        step="1"
                        style={{ width: 64 }}
                        value={editDraft.quantity}
                        onChange={(e) =>
                          setEditDraft((d) => ({ ...d, quantity: e.target.value }))
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        inputMode="decimal"
                        style={{ width: 90 }}
                        value={editDraft.unitAmount}
                        onChange={(e) =>
                          setEditDraft((d) => ({ ...d, unitAmount: e.target.value }))
                        }
                      />
                    </td>
                    <td>—</td>
                    <td className="td-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => void saveEdit(it.id)}
                      >
                        Save
                      </button>{" "}
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ) : (
                  <tr key={it.id}>
                    <td>{it.name}</td>
                    <td>
                      {/* T####### §2 — the line item's product was plain text,
                          so a deal was a dead end for its own catalogue. */}
                      {it.product_id ? (
                        <EntityRef
                          table="products"
                          id={it.product_id}
                          label={it.product_name || undefined}
                          noGlyph
                        />
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{it.quantity}</td>
                    <td>{formatCents(it.unit_amount_cents)}</td>
                    <td>
                      {it.unit_amount_cents != null
                        ? formatCents(it.unit_amount_cents * it.quantity)
                        : "—"}
                    </td>
                    <td className="td-actions">
                      <button type="button" className="btn" onClick={() => beginEdit(it)}>
                        Edit
                      </button>{" "}
                      <button
                        type="button"
                        className="btn btn-bad"
                        disabled={busy}
                        onClick={() => void removeItem(it.id)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ),
              )
            )}
          </tbody>
          {items.length > 0 ? (
            <tfoot>
              <tr>
                <td colSpan={4} style={{ textAlign: "right", fontWeight: 600 }}>
                  Total
                </td>
                <td style={{ fontWeight: 600 }}>{formatCents(total)}</td>
                <td></td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      )}

      <div className="mirror-controls" style={{ flexWrap: "wrap", gap: "0.5rem", marginTop: "0.75rem" }}>
        <label>
          Name{" "}
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="Line item name"
          />
        </label>
        <label>
          Product{" "}
          <select
            value={draft.productId}
            onChange={(e) => applyProductToDraft(e.target.value, setDraft, draft)}
          >
            <option value="">—</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Qty{" "}
          <input
            type="number"
            min="0.01"
            step="1"
            style={{ width: 64 }}
            value={draft.quantity}
            onChange={(e) => setDraft((d) => ({ ...d, quantity: e.target.value }))}
          />
        </label>
        <label>
          Unit price ($){" "}
          <input
            type="text"
            inputMode="decimal"
            style={{ width: 90 }}
            value={draft.unitAmount}
            onChange={(e) => setDraft((d) => ({ ...d, unitAmount: e.target.value }))}
          />
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={adding}
          onClick={() => void addItem()}
        >
          {adding ? "Adding…" : "Add line item"}
        </button>
      </div>
    </section>
  );
}
