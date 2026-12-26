"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";

const KIND_LABELS: Record<string, string> = {
  deck: "Deck",
  "one-pager": "One-pager",
  logo: "Logo",
  pack: "Pack",
  image: "Image",
  doc: "Doc",
  other: "Other",
};
const KINDS = Object.keys(KIND_LABELS);
const DOMAINS = ["ld", "cb", "shared"];

type Brand = { id: string; slug: string; name: string };

type Asset = {
  id: string;
  slug: string;
  title: string;
  kind: string;
  domain: string | null;
  campaign_id: string | null;
  project_id: string | null;
  current_version_id: string | null;
  notes: string | null;
  brand_id: string | null;
  brand_slug: string | null;
  brand_name: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS = [
  { key: "title", label: "Title" },
  { key: "kind", label: "Kind" },
  { key: "brand", label: "Brand" },
  { key: "domain", label: "Domain" },
  { key: "current", label: "Current version" },
  { key: "updated", label: "Updated" },
  { key: "actions", label: "" },
];

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: "POST", credentials: "same-origin", body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiRequestError(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`, res.status);
  }
  return body as T;
}

/** Row click / Name cell → shared entity drawer (T#######), same convention
 * as every other Cockpit list — see (internal agent config)
 * Version history, download, and set-current/add-version actions live in
 * the drawer body (OpsRecordDrawer's MarketingAssetBody); this board stays
 * scan-only + the create form + a quick "Upload version" shortcut. */
export function MarketingAssetsBoard() {
  const drawer = useEntityDrawerOptional();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [brands, setBrands] = useState<Brand[]>([]);

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newKind, setNewKind] = useState("other");
  const [newDomain, setNewDomain] = useState("");
  const [newBrand, setNewBrand] = useState("");
  const [newFile, setNewFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (kindFilter) params.set("kind", kindFilter);
      if (domainFilter) params.set("domain", domainFilter);
      if (brandFilter) params.set("brand_id", brandFilter);
      const q = params.toString();
      const data = await apiGet<{ ok: boolean; assets: Asset[] }>(`/cockpit/api/assets${q ? `?${q}` : ""}`);
      setAssets(data.assets);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setAssets([]);
    } finally {
      setLoading(false);
    }
  }, [kindFilter, domainFilter, brandFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    apiGet<{ ok: boolean; brands: Brand[] }>("/cockpit/api/brands")
      .then((d) => setBrands(d.brands))
      .catch(() => setBrands([]));
  }, []);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("marketing_assets");
  const { filterRows: relFilterRows } = relFilter;

  const rows = useMemo(
    () => relFilterRows(assets, (a) => a.id),
    [assets, relFilterRows],
  );

  function openAsset(assetId: string) {
    drawer?.openEntity("marketing_assets", assetId);
  }

  async function uploadVersion(assetId: string, file: File) {
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      await apiUpload(`/cockpit/api/assets/${assetId}/versions`, form);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function createAsset() {
    if (!newTitle.trim()) {
      setError("title is required");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await apiSend<{ ok: boolean; asset: Asset }>("/cockpit/api/assets", "POST", {
        title: newTitle.trim(),
        kind: newKind,
        domain: newDomain || undefined,
        brand_id: newBrand || undefined,
      });
      if (newFile) {
        const form = new FormData();
        form.set("file", newFile);
        await apiUpload(`/cockpit/api/assets/${created.asset.id}/versions`, form);
      }
      setShowCreate(false);
      setNewTitle("");
      setNewKind("other");
      setNewDomain("");
      setNewBrand("");
      setNewFile(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Marketing — Assets</h1>
          <p>
            Versioned decks, one-pagers, logos, and packs. Every upload is a new
            immutable version; one version is marked current per asset.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? "Cancel" : "New asset"}
        </button>
      </div>

      {showCreate ? (
        <div className="mirror-controls" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
          <label>
            Title{" "}
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. DQ360 One-Pager"
            />
          </label>
          <label>
            Kind{" "}
            <select value={newKind} onChange={(e) => setNewKind(e.target.value)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Domain{" "}
            <select value={newDomain} onChange={(e) => setNewDomain(e.target.value)}>
              <option value="">—</option>
              {DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            Brand{" "}
            <select value={newBrand} onChange={(e) => setNewBrand(e.target.value)}>
              <option value="">—</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            File (optional — v1){" "}
            <input type="file" onChange={(e) => setNewFile(e.target.files?.[0] ?? null)} />
          </label>
          <button type="button" className="btn btn-primary" disabled={creating} onClick={() => void createAsset()}>
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
      ) : null}

      <div className="mirror-controls">
        <label>
          Kind{" "}
          <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
            <option value="">All kinds</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Brand{" "}
          <select value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">All brands</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Domain{" "}
          <select value={domainFilter} onChange={(e) => setDomainFilter(e.target.value)}>
            <option value="">All domains</option>
            {DOMAINS.map((d) => (
              <option key={d} value={d}>
                {d.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={rows.length} noun="Assets" />

      {loading ? (
        <div className="empty">Loading assets…</div>
      ) : (
        <DataTable columns={COLUMNS} empty="No marketing assets yet — create one above.">
          {rows.length === 0
            ? undefined
            : rows.map((asset) => (
                <tr key={asset.id} className="row-clickable" onClick={() => openAsset(asset.id)}>
                  <td>
                    <NameButton onOpen={() => openAsset(asset.id)}>{asset.title}</NameButton>
                  </td>
                  <td>{KIND_LABELS[asset.kind] || asset.kind}</td>
                  <td>
                    {asset.brand_name ? (
                      <span className="chip">{asset.brand_name}</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>{asset.domain ? asset.domain.toUpperCase() : "—"}</td>
                  <td>{asset.current_version_id ? "set" : "—"}</td>
                  <td>{formatWhen(asset.updated_at)}</td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="View"
                      onPrimary={() => openAsset(asset.id)}
                      more={[
                        {
                          label: "Upload version",
                          onClick: () => {
                            const input = document.createElement("input");
                            input.type = "file";
                            input.onchange = () => {
                              const f = input.files?.[0];
                              if (f) void uploadVersion(asset.id, f);
                            };
                            input.click();
                          },
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}
    </>
  );
}
