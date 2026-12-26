"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { EntityRef } from "@/components/EntityRef";
import { apiGet, apiSend } from "@/lib/api/client";
import type { CampaignProductLink, Product } from "@/lib/products";

/**
 * Campaign drawer — Products section (T#######). Lists products linked via
 * `campaign_products` with a picker to link another and an unlink per row.
 * Writes go straight to /cockpit/api/campaigns/:id/products — campaign_products
 * is a plain join table, not one of the apply_field_write CRUD tables.
 */
export function CampaignProductsPanel({ campaignId }: { campaignId: string }) {
  const [links, setLinks] = useState<CampaignProductLink[]>([]);
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const [linksRes, productsRes] = await Promise.all([
        apiGet<{ products: CampaignProductLink[] }>(
          `/cockpit/api/campaigns/${campaignId}/products`,
        ),
        apiGet<{ products: Product[] }>("/cockpit/api/products?status=active"),
      ]);
      setLinks(linksRes.products || []);
      setAllProducts(productsRes.products || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(load);

  const linkedIds = new Set(links.map((l) => l.product_id));
  const available = allProducts.filter((p) => !linkedIds.has(p.id));

  async function linkProduct() {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/campaigns/${campaignId}/products`, "POST", {
        product_id: pick,
      });
      setPick("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function unlinkProduct(productId: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(
        `/cockpit/api/campaigns/${campaignId}/products/${productId}`,
        "DELETE",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="drawer-section">
      <h3>Products</h3>
      {error ? <div className="error">{error}</div> : null}
      {loading ? (
        <p className="task-desc">Fetching products…</p>
      ) : links.length === 0 ? (
        <p className="task-desc related-list-empty">No products linked yet.</p>
      ) : (
        <ul className="related-list">
          {links.map((l) => (
            <li key={l.id}>
              {/* T####### §4.1 — the product name is an EntityRef, so it is a
                  real link (cmd-click opens /products) rather than a row-level
                  click handler, and Unlink is its own button instead of a
                  role="button" span nested inside one. */}
              <span className="related-list-row inert">
                <span className="related-list-name">
                  {l.product_status ? (
                    <span
                      className={`chip chip-${l.product_status === "active" ? "ok" : "off"} related-list-chip`}
                    >
                      {l.product_status}
                    </span>
                  ) : null}
                  <EntityRef
                    table="products"
                    id={l.product_id}
                    label={l.product_name || undefined}
                    noGlyph
                  />
                </span>
                <button
                  type="button"
                  className="related-list-open"
                  // The row is inert now (the name is the link), so the
                  // row-hover rule that normally reveals this control never
                  // fires — keep it visible on its own.
                  style={{ opacity: 1, cursor: "pointer", background: "transparent", border: 0 }}
                  disabled={busy}
                  onClick={() => void unlinkProduct(l.product_id)}
                >
                  Unlink
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="mirror-controls" style={{ gap: "0.5rem", marginTop: "0.75rem" }}>
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Select a product…</option>
          {available.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!pick || busy}
          onClick={() => void linkProduct()}
        >
          Link product
        </button>
      </div>
    </section>
  );
}
