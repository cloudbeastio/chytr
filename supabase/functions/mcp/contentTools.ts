// Draft, approve and schedule a newsletter or an X post (T#######). A person approves every send.

type Ctx = {
  args: Record<string, unknown>;
  // deno-lint-ignore no-explicit-any
  serviceSb: any;
  actorRuntimeId?: string | null;
  patWorkspaceId?: string | null;
  patOwnerUserId?: string | null;
  authUserId?: string | null;
};

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function call(ctx: Ctx, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await ctx.serviceSb.rpc(fn, args);
  if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
  return data;
}

const uid = (ctx: Ctx) => ctx.patOwnerUserId ?? ctx.authUserId ?? null;

function pick(args: Record<string, unknown>, keys: string[]) {
  const p: Record<string, unknown> = {};
  for (const k of keys) if (args[k] !== undefined) p[k] = args[k];
  return p;
}

// Shared by draft and update.
const FIELDS = (() => ({
    title: { type: "string", description: "For a newsletter this is the subject line" },
    body: { type: "string", description: "Newsletter: markdown or HTML. The postal address and unsubscribe link are added for you." },
    campaign_id: { type: "string", description: "Newsletter: the campaign whose Resend segment is the audience. Default: the install's newsletter campaign." },
    send_to: { type: "string", enum: ["me", "list"], description: "Newsletter: me is the test recipient only, list is everyone on the campaign's Resend segment. Default me." },
    body_format: { type: "string", enum: ["markdown", "html"], description: "Newsletter. Default markdown." },
    text_body: { type: "string", description: "Newsletter: your own plain-text version" },
    connection_id: { type: "string", description: "X post: the connected X account. Default: the parent post's account, or the only connected one." },
    parent_item_id: { type: "string", description: "X post: the post this one replies to or reposts" },
    post_kind: { type: "string", enum: ["original", "thread_reply", "repost"], description: "X post" },
    media_refs: { type: "array", items: { type: "object" }, description: "X post: files to attach" },
}))();
const UPDATE_KEYS = Object.keys(FIELDS);
const DRAFT_KEYS = ["content_type", ...UPDATE_KEYS];

export const CONTENT_TOOLS = {
  content_item_draft: {
    scopes: ["campaigns:write"],
    description:
      'Draft one newsletter issue or X post. Saves it as drafted; nothing is sent. Then ask with content_item_request_approval. A newsletter goes to the user\'s own address (send_to "me") unless you set send_to "list"; the first one on an install must be "me". Returns {ok, item_id, status, missing}, where missing names every setting that still blocks sending. Admin tokens only.',
    inputSchema: {
      type: "object",
      properties: {
        content_type: { type: "string", enum: ["newsletter", "x_post"] },
        ...FIELDS,
      },
      required: ["content_type", "title", "body"],
    },
    async run(ctx: Ctx) {
      return call(ctx, "content_item_draft", {
        p_user_id: uid(ctx),
        p: pick(ctx.args, DRAFT_KEYS),
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
    },
  },
  content_item_update: {
    scopes: ["campaigns:write"],
    description:
      "Change a newsletter or X post that was not sent. It goes back to drafted and its approval no longer counts, so ask again. Refused once it is being sent.",
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string" },
        ...FIELDS,
      },
      required: ["item_id"],
    },
    async run(ctx: Ctx) {
      const id = str(ctx.args.item_id);
      if (!id || !UUID.test(id)) return { ok: false, error: "invalid_arguments", message: "item_id is not an id" };
      const p = pick(ctx.args, UPDATE_KEYS);
      if (Object.keys(p).length === 0) return { ok: false, error: "invalid_arguments", message: "no field to change" };
      return call(ctx, "content_item_update", { p_user_id: uid(ctx), p_item_id: id, p });
    },
  },
  content_item_request_approval: {
    scopes: ["approvals:write"],
    description:
      'Ask a person to approve sending an item at a set time. Creates one card (content_publish) that shows the text, the audience and the time. Only a signed-in admin can approve it, never an agent. After approval the item is scheduled and the sender job sends it within 15 minutes of that time, an X post within 5. For a thread, ask for the first post: one card covers every post under it. Returns {pending_approval:true, approval_id} or {ok:false, error:"not_ready", missing}. job says whether the sender job is on; if it is off, ask with background_job_propose for resend-publisher-tick (newsletter) or x-publisher-tick (X post).',
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string" },
        scheduled_for: { type: "string", description: "ISO 8601 with a time zone, in the future. Leave the person time to approve." },
        reason: { type: "string", description: "Why it should go out, for the person who decides" },
      },
      required: ["item_id", "scheduled_for", "reason"],
    },
    async run(ctx: Ctx) {
      const id = str(ctx.args.item_id);
      if (!id || !UUID.test(id)) return { ok: false, error: "invalid_arguments", message: "item_id is not an id" };
      const sf = str(ctx.args.scheduled_for);
      if (!sf || !/(Z|[+-]\d{2}:?\d{2})$/i.test(sf) || !Number.isFinite(Date.parse(sf)))
        return { ok: false, error: "invalid_arguments", message: "scheduled_for is an ISO time with a time zone, for example 2027-01-05T17:00:00Z" };
      const reason = str(ctx.args.reason);
      if (!reason) return { ok: false, error: "invalid_arguments", message: "reason is required" };
      return call(ctx, "content_item_request_approval", {
        p_user_id: uid(ctx),
        p_item_id: id,
        p_scheduled_for: new Date(sf).toISOString(),
        p_reason: reason,
        p_workspace_id: ctx.patWorkspaceId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
    },
  },
  content_item_cancel: {
    scopes: ["campaigns:write"],
    description: "Cancel an item that was not sent and withdraw its card.",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string" } },
      required: ["item_id"],
    },
    async run(ctx: Ctx) {
      const id = str(ctx.args.item_id);
      if (!id || !UUID.test(id)) return { ok: false, error: "invalid_arguments", message: "item_id is not an id" };
      return call(ctx, "content_item_cancel", { p_user_id: uid(ctx), p_item_id: id });
    },
  },
  content_items_list: {
    scopes: ["campaigns:read"],
    description:
      "Newsletters, X posts and other content items with status, send time, last error and latest approval card. With item_id also the text and what still blocks sending. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string" },
        status: { type: "string" },
        content_type: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      },
    },
    async run(ctx: Ctx) {
      const id = str(ctx.args.item_id);
      if (id && !UUID.test(id)) return { ok: false, error: "invalid_arguments", message: "item_id is not an id" };
      return call(ctx, "content_items_list", {
        p_user_id: uid(ctx),
        p_item_id: id,
        p_status: str(ctx.args.status),
        p_content_type: str(ctx.args.content_type),
        p_limit: typeof ctx.args.limit === "number" ? ctx.args.limit : 25,
      });
    },
  },
  newsletter_setup_status: {
    scopes: ["work:read"],
    description:
      "Shows what a newsletter still needs on this install: missing settings with who sets them and where, whether a test was sent, whether the sender job and the list job are on, and the last result. Never returns a value of a setting. Read-only.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: { type: "string" } },
    },
    async run(ctx: Ctx) {
      const cid = str(ctx.args.campaign_id);
      if (cid && !UUID.test(cid)) return { ok: false, error: "invalid_arguments", message: "campaign_id is not an id" };
      return call(ctx, "newsletter_setup_status", { p_campaign_id: cid });
    },
  },
};
