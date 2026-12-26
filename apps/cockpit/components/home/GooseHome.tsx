import Link from "next/link";
import type { ReactNode } from "react";
import { HomeRecordLink, HomeTaskLink, HomeThreadLink } from "@/components/home/HomeTaskLink";
import type { GooseThreadRef } from "@/lib/goose/contracts";
import {
  loadGooseStatus,
  type HomeGoalResult,
  type HomeGoalsResult,
  type HomeGooseStatus,
  type HomeNeedsYou,
  type HomeSince,
} from "@/lib/homeData";
import { createClient } from "@/lib/supabase/server";
import { taskPinHref } from "@/lib/navPrefs";
import { formatGoalValue, periodLabel, timeAgo, type RowIcon } from "@/lib/homeView";
import { GooseHomeQuickAccess } from "@/components/home/GooseHomeQuickAccess";
import styles from "./GooseHome.module.css";

/**
 * T####### — the Home view from the "Cockpit · A day with Goose" mockup:
 * greeting, one goal card, Needs you, Since you left. Server-rendered, no
 * client state, no writes. Styles are scoped (CSS module) so this slice does
 * not collide with part 1's shared primitives in globals.css.
 *
 * The goal card's "How do we close the gap?" CTA is intentionally NOT
 * rendered: /chat (DeckChat) has no prefill parameter, and the task says to
 * hide the CTA in that case rather than add behaviour (Goose chat is slice 2).
 */

function Svg({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

const ROW_ICONS: Record<RowIcon, ReactNode> = {
  doc: (
    <Svg>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </Svg>
  ),
  people: (
    <Svg>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" />
    </Svg>
  ),
  task: (
    <Svg>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </Svg>
  ),
  merge: (
    <Svg>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="12" r="2.5" />
      <path d="M6 8.5v7M8.5 6c5 0 7 2 7.5 3.5" />
    </Svg>
  ),
  pr: (
    <Svg>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 3.5 10.5 6 13 8.5" />
    </Svg>
  ),
  chat: (
    <Svg>
      <path d="M20 12a8 8 0 0 1-11.5 7.2L4 20l1-4.2A8 8 0 1 1 20 12z" />
    </Svg>
  ),
  spark: (
    <Svg>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />
    </Svg>
  ),
  check: (
    <Svg>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </Svg>
  ),
};

const IconTarget = () => (
  <Svg size={18}>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="4.5" />
    <path d="M12 12 20 4M16 4h4v4" />
  </Svg>
);
const IconChevron = () => (
  <Svg size={16}>
    <path d="m9 6 6 6-6 6" />
  </Svg>
);
const IconArrow = () => (
  <Svg size={15}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Svg>
);
const IconClock = () => (
  <Svg size={16}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Svg>
);

function SectionHead({ title, href, link }: { title: string; href: string; link: string }) {
  return (
    <div className={styles.sectionHead}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <Link href={href} className={styles.sectionLink}>
        {link} <IconArrow />
      </Link>
    </div>
  );
}

export function GoalCard({ data }: { data: HomeGoalResult }) {
  const g = data.goal;
  if (!g) {
    return (
      <section className={styles.card} aria-label="Goal" data-testid="home-goal">
        <div className={styles.goalHead}>
          <span className={styles.goalName}>
            <IconTarget /> Goal
          </span>
        </div>
        <p className={styles.empty} data-testid="home-goal-empty">
          {data.error
            ? `Couldn't load goals: ${data.error}`
            : "No goal has a target yet. Set a target on a charter measure in Goals, or add a goal to Home from Goals."}
        </p>
        <div className={styles.goalFoot}>
          <span className={styles.muted}>Targets come from charter measures.</span>
          <Link href="/goals" className={styles.sectionLink}>
            Goals <IconArrow />
          </Link>
        </div>
      </section>
    );
  }
  const p = g.progress;
  const valueText = g.actual === null ? "—" : formatGoalValue(g.actual, g.unit);
  return (
    <section
      className={styles.card}
      aria-label={`Goal: ${g.metric_name}`}
      data-testid="home-goal"
      data-metric-key={g.metric_key}
      data-display={g.display}
    >
      <div className={styles.goalHead}>
        <span className={styles.goalName}>
          <IconTarget /> {g.metric_name}
        </span>
        {g.period ? <span className={styles.goalPeriod}>{periodLabel(g.period)}</span> : null}
      </div>
      <div className={styles.goalValue}>
        <strong>{valueText}</strong>
        {g.target !== null ? (
          <span>
            {g.display === "versus" ? " vs target " : " of "}
            {formatGoalValue(g.target, g.unit)}
          </span>
        ) : null}
      </div>
      {g.display === "progress" ? (
        <>
          <div
            className={styles.track}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={p?.pct ?? 0}
            aria-label={`${g.metric_name} progress`}
          >
            <div className={styles.fill} style={{ width: `${p?.pct ?? 0}%` }} />
          </div>
          <div className={styles.goalStats}>
            <span>{p ? `${p.pct}% of target` : g.actual_note || "no data yet"}</span>
            <span>{p ? `${formatGoalValue(p.remaining, g.unit)} remaining` : ""}</span>
          </div>
        </>
      ) : (
        <div className={styles.goalStats}>
          <span data-testid="home-goal-note">
            {g.display === "no-target"
              ? "No target set"
              : g.direction === "down"
                ? "Lower is better"
                : "Target set"}
            {g.actual === null && g.actual_note ? ` · ${g.actual_note}` : ""}
          </span>
          <span />
        </div>
      )}
      <div className={styles.goalFoot}>
        <span className={styles.muted}>
          {g.charter_id
            ? `${g.charter_title}${g.charter_status !== "published" ? " · draft charter" : ""}`
            : "Not on a charter"}
        </span>
        <Link href="/goals" className={styles.sectionLink}>
          Goals <IconArrow />
        </Link>
      </div>
    </section>
  );
}

/**
 * T####### — Home's goal cards: the goals the user added on /goals (up to 3,
 * in the order added), or today's automatic pick when none are chosen.
 */
export function GoalCards({ data }: { data: HomeGoalsResult }) {
  if (!data.goals.length) {
    return <GoalCard data={{ goal: null, error: data.error }} />;
  }
  return (
    <div className={styles.goalList} data-testid="home-goals" data-chosen={data.chosen ? "1" : "0"}>
      {data.goals.map((g) => (
        <GoalCard key={g.metric_key} data={{ goal: g, error: null }} />
      ))}
      {data.chosen ? (
        <p className={styles.goalListFoot}>
          <Link href="/goals" className={styles.sectionLink} data-testid="home-goals-change">
            Change Home goals <IconArrow />
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function NeedsYou({ data }: { data: HomeNeedsYou }) {
  return (
    <section aria-label="Needs you" data-testid="home-needs-you">
      <SectionHead title="Needs you" href="/approvals" link="Inbox" />
      {data.error ? (
        <p className={styles.empty}>Couldn&apos;t load approvals: {data.error}</p>
      ) : data.rows.length === 0 ? (
        <p className={styles.empty}>You&apos;re clear — nothing is waiting on you.</p>
      ) : (
        <ul className={styles.list}>
          {data.rows.map((r) => (
            <li key={r.id}>
              <Link
                href={`/approvals?approval=${encodeURIComponent(r.id)}`}
                className={styles.row}
                data-approval-id={r.id}
              >
                <span className={styles.tile}>{ROW_ICONS[r.icon]}</span>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{r.title}</span>
                  <span className={styles.rowMeta}>
                    {[r.desk_name, r.type_label].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className={styles.rowAction}>Review</span>
                <span className={styles.chev}>
                  <IconChevron />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SinceYouLeft({ data, now }: { data: HomeSince; now: Date }) {
  return (
    <section aria-label="Since you left" data-testid="home-since">
      <SectionHead title="Since you left" href="/dash" link="View briefing" />
      {data.error ? (
        <p className={styles.empty}>Couldn&apos;t load recent work: {data.error}</p>
      ) : data.rows.length === 0 ? (
        <p className={styles.empty}>No work finished in the last 24 hours.</p>
      ) : (
        <ul className={styles.sinceList}>
          {data.rows.map((r) => (
            <li key={r.id} data-work-item-id={r.id}>
              {r.task_id ? (
                <HomeTaskLink
                  taskId={r.task_id}
                  href={taskPinHref(r.task_id)}
                  className={styles.sinceRow}
                  title={r.task_short_id ? `Open ${r.task_short_id}` : "Open task"}
                >
                  <span className={styles.sinceIcon}>
                    <IconClock />
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.sinceTitle}>{r.title}</span>
                    <span className={styles.rowMeta}>
                      {[r.task_short_id || r.short_id, r.desk_name, timeAgo(r.updated_at, now)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </HomeTaskLink>
              ) : (
                <div className={styles.sinceRow}>
                  <span className={styles.sinceIcon}>
                    <IconClock />
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.sinceTitle}>{r.title}</span>
                    <span className={styles.rowMeta}>
                      {[r.task_short_id || r.short_id, r.desk_name, timeAgo(r.updated_at, now)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---- Goose status block (T####### item 19, design §7.10) ----
 * Threads that need input, failed, are running or recently finished; the
 * pending counts; records with a stuck thread. Read-only. Thread rows open the
 * thread in the page sheet (href `?goose=thread:<id>`), record rows open the
 * shared drawer. */
function threadHref(id: string): string {
  return `?goose=thread:${encodeURIComponent(id)}`;
}

function GooseStatusBlock({ data }: { data: HomeGooseStatus }) {
  if (data.error) {
    return (
      <section aria-label="Goose" data-testid="home-goose-status">
        <SectionHead title="Goose" href="?goose=open" link="Open Goose" />
        <p className={styles.empty}>Couldn&apos;t load Goose status: {data.error}</p>
      </section>
    );
  }

  const s = data.summary;
  if (!s) {
    return (
      <section aria-label="Goose" data-testid="home-goose-status">
        <SectionHead title="Goose" href="?goose=open" link="Open Goose" />
        <p className={styles.empty}>Nothing running.</p>
      </section>
    );
  }

  const countParts: ReactNode[] = [];
  if (s.approvals_pending > 0) {
    countParts.push(
      <Link href="/approvals" key="approvals">
        {s.approvals_pending} pending approval{s.approvals_pending === 1 ? "" : "s"}
      </Link>,
    );
  }
  if (s.proposals_open > 0) {
    countParts.push(
      <span key="proposals">
        {s.proposals_open} task proposal{s.proposals_open === 1 ? "" : "s"}
      </span>,
    );
  }
  if (s.memory_pending > 0) {
    countParts.push(
      <span key="memory">
        {s.memory_pending} {s.memory_pending === 1 ? "memory" : "memories"} to confirm
      </span>,
    );
  }

  const groups: { label: string; icon: ReactNode; items: GooseThreadRef[]; limit?: number }[] = [
    { label: "Needs input", icon: ROW_ICONS.chat, items: s.needs_input },
    { label: "Failed", icon: ROW_ICONS.spark, items: s.failed },
    { label: "In progress", icon: ROW_ICONS.spark, items: s.in_progress, limit: 5 },
    { label: "Completed", icon: ROW_ICONS.check, items: s.completed_recent, limit: 5 },
  ];

  const threadRows = groups.flatMap((g) =>
    (g.limit ? g.items.slice(0, g.limit) : g.items).map((t) => ({ ...t, label: g.label, icon: g.icon })),
  );

  const hasThreads = threadRows.length > 0;
  const hasStuck = s.stuck_records.length > 0;
  const allCountsZero = s.approvals_pending === 0 && s.proposals_open === 0 && s.memory_pending === 0;

  const worstLabels: Record<"needs_input" | "failed" | "stalled", string> = {
    needs_input: "needs input",
    failed: "failed",
    stalled: "stalled",
  };

  return (
    <section aria-label="Goose" data-testid="home-goose-status">
      <SectionHead title="Goose" href="?goose=open" link="Open Goose" />
      {countParts.length > 0 && (
        <p className={styles.rowMeta} data-testid="home-goose-counts">
          {countParts.map((part, i) => (
            <span key={i}>
              {i > 0 ? " · " : ""}
              {part}
            </span>
          ))}
        </p>
      )}
      {hasThreads && (
        <ul className={styles.list}>
          {threadRows.map((t) => (
            <li key={t.thread_id} data-thread-id={t.thread_id}>
              <HomeThreadLink threadId={t.thread_id} href={threadHref(t.thread_id)} className={styles.row}>
                <span className={styles.tile}>{t.icon}</span>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{t.title}</span>
                  <span className={styles.rowMeta}>{t.label}{t.reason ? ` · ${t.reason}` : ""}</span>
                </span>
                <span className={styles.rowAction}>Open</span>
                <span className={styles.chev}><IconChevron /></span>
              </HomeThreadLink>
            </li>
          ))}
        </ul>
      )}
      {hasStuck && (
        <ul className={styles.list} data-testid="home-goose-stuck">
          {s.stuck_records.map((r) => (
            <li key={`${r.table}:${r.id}`}>
              <HomeRecordLink table={r.table} id={r.id} className={styles.row}>
                <span className={styles.tile}>{ROW_ICONS.doc}</span>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{r.label}</span>
                  <span className={styles.rowMeta}>{r.table} · {worstLabels[r.worst]}</span>
                </span>
                <span className={styles.rowAction}>Open</span>
                <span className={styles.chev}>
                  <IconChevron />
                </span>
              </HomeRecordLink>
            </li>
          ))}
        </ul>
      )}
      {!hasThreads && !hasStuck && allCountsZero && (
        <p className={styles.empty}>Nothing running. Goose has no open threads.</p>
      )}
    </section>
  );
}

/** Used when the page did not pass `status`: one read-only RPC on the session
 * client (RLS), so the block works without a change to the Home page. */
async function GooseStatusLoader() {
  const sb = await createClient();
  return <GooseStatusBlock data={await loadGooseStatus(sb)} />;
}

export function GooseHome({
  eyebrow,
  greeting,
  subline,
  goal,
  needs,
  since,
  status,
  nowIso,
  quickAccess,
}: {
  eyebrow: string;
  greeting: string;
  subline: string;
  goal: HomeGoalsResult;
  needs: HomeNeedsYou;
  since: HomeSince;
  /** Goose status (`loadGooseStatus`). Omitted ⇒ the block loads it itself;
   * `null` ⇒ no block. */
  status?: HomeGooseStatus | null;
  nowIso: string;
  quickAccess?: React.ReactNode;
}) {
  const now = new Date(nowIso);
  return (
    <div className={styles.home} data-testid="goose-home">
      <header className={styles.hello}>
        <p className={styles.eyebrow}>{eyebrow}</p>
        <h1 className={styles.greeting}>{greeting}</h1>
        <p className={styles.subline}>{subline}</p>
      </header>
      <GoalCards data={goal} />
      {status === undefined ? (
        <GooseStatusLoader />
      ) : status ? (
        <GooseStatusBlock data={status} />
      ) : null}
      <NeedsYou data={needs} />
      <SinceYouLeft data={since} now={now} />
      {quickAccess}
    </div>
  );
}
