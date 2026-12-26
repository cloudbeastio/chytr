import Link from "next/link";
import { notFound } from "next/navigation";
import {
  docStaticParams,
  loadNav,
  loadPublishedDoc,
  resolveDocsRoot,
  type DocNavEntry,
} from "@/lib/publicDocs";

export const dynamic = "force-dynamic";

export function generateStaticParams() {
  return docStaticParams(resolveDocsRoot());
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string; slug: string }>;
}) {
  const { section, slug } = await params;
  const doc = loadPublishedDoc(resolveDocsRoot(), section, slug);
  return { title: doc ? `${doc.title} · Docs` : "Docs" };
}

function sidebar(entries: DocNavEntry[], section: string, slug: string) {
  const groups: Array<{ title: string; order: number; pages: DocNavEntry[] }> = [];
  for (const entry of entries) {
    if (entry.status !== "published" || entry.unlisted) continue;
    let group = groups.find((g) => g.title === entry.sectionTitle);
    if (!group) {
      group = { title: entry.sectionTitle, order: entry.sectionOrder, pages: [] };
      groups.push(group);
    }
    group.pages.push(entry);
  }
  groups.sort((a, b) => a.order - b.order);
  for (const group of groups) group.pages.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
  return (
    <nav className="doc-nav" aria-label="Documentation">
      {groups.map((group) => (
        <div key={group.title}>
          <p className="doc-nav-section">{group.title}</p>
          <ul>
            {group.pages.map((page) => {
              const href = `/docs/cockpit/${page.section}/${page.slug}`;
              const current = page.section === section && page.slug === slug;
              return (
                <li key={href}>
                  <Link href={href} aria-current={current ? "page" : undefined}>
                    {page.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export default async function CockpitDocPage({
  params,
}: {
  params: Promise<{ section: string; slug: string }>;
}) {
  const { section, slug } = await params;
  const root = resolveDocsRoot();
  const doc = loadPublishedDoc(root, section, slug);
  if (!doc) notFound();
  return (
    <div className="doc-layout">
      {sidebar(loadNav(root), section, slug)}
      <article className="doc-body">
        <h1>{doc.title}</h1>
        {doc.description ? <p className="muted">{doc.description}</p> : null}
        <div dangerouslySetInnerHTML={{ __html: doc.html }} />
      </article>
    </div>
  );
}
