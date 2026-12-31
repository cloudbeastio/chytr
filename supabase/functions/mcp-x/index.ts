import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createPlatformMcpHandler, type ToolDef } from "../_shared/platformMcp/handler.ts";
import {
  bookmarks,
  engagementSummary,
  likedTweets,
  listConnections,
  resolveXConnection,
  searchRecent,
  tweetLookup,
  userLookup,
  userMentions,
  userTimeline,
  xAccessForConnection,
  xUserIdFromConnection,
} from "../_shared/xReadClient.ts";

const X_READ_SCOPE = "marketing:x:read";
const ACCOUNT_HELP =
  "Which connected X account to use (x_connections_list). Leave it and label out when only one is connected.";

/** The account named in the call, if any. resolveXConnection picks the only one or asks which. */
function accountArgs(args: Record<string, unknown>): { connection_id?: string; label?: string } {
  if (args.connection_id != null) return { connection_id: String(args.connection_id) };
  return args.label != null ? { label: String(args.label) } : {};
}

function ownerUserId(ctx: { patOwnerUserId: string | null; authUserId: string | null }): string {
  const id = ctx.patOwnerUserId ?? ctx.authUserId;
  if (!id) throw new Error("no owner for token");
  return id;
}

function connectionsClient(ctx: { sb: Parameters<ToolDef["run"]>[0]["sb"]; serviceSb: Parameters<ToolDef["run"]>[0]["serviceSb"]; patOwnerUserId: string | null }) {
  return ctx.patOwnerUserId ? ctx.serviceSb : ctx.sb;
}

const TOOLS: Record<string, ToolDef> = {
  x_connections_list: {
    scopes: [X_READ_SCOPE],
    description: "List connected X handles (Postgres only).",
    inputSchema: { type: "object", properties: {} },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const rows = await listConnections(sb, userId);
      return {
        connections: rows.map((c) => ({
          id: c.id,
          label: c.label,
          handle: c.account_email,
          x_user_id: (c.metadata?.x_user_id as string | undefined) ?? null,
          scopes: c.scopes,
          created_at: c.created_at,
        })),
      };
    },
  },

  x_engagement_summary: {
    scopes: [X_READ_SCOPE],
    description: "Metrics of the 10 newest posts of each connected X account.",
    inputSchema: {
      type: "object",
      properties: {
        max_results: {
          type: "integer",
          minimum: 10,
          maximum: 10,
          description: "Fixed at 10 per account",
        },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      return await engagementSummary(ctx.serviceSb, userId, {
        max_results: Number(ctx.args.max_results ?? 10),
      });
    },
  },

  x_search_recent: {
    scopes: [X_READ_SCOPE],
    description: "Search recent posts (7-day window).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "X search query (required)" },
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
        max_results: { type: "integer", minimum: 10, maximum: 25 },
        next_token: { type: "string" },
        start_time: { type: "string" },
        end_time: { type: "string" },
      },
      required: ["query"],
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await searchRecent(access, String(ctx.args.query), {
        max_results: ctx.args.max_results != null ? Number(ctx.args.max_results) : undefined,
        next_token: ctx.args.next_token != null ? String(ctx.args.next_token) : undefined,
        start_time: ctx.args.start_time != null ? String(ctx.args.start_time) : undefined,
        end_time: ctx.args.end_time != null ? String(ctx.args.end_time) : undefined,
      });
    },
  },

  x_user_timeline: {
    scopes: [X_READ_SCOPE],
    description: "User post timeline.",
    inputSchema: {
      type: "object",
      properties: {
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
        max_results: { type: "integer", minimum: 10, maximum: 25 },
        pagination_token: { type: "string" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const xUserId = xUserIdFromConnection(conn);
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await userTimeline(access, xUserId, {
        max_results: ctx.args.max_results != null ? Number(ctx.args.max_results) : undefined,
        pagination_token: ctx.args.pagination_token != null
          ? String(ctx.args.pagination_token)
          : undefined,
      });
    },
  },

  x_user_mentions: {
    scopes: [X_READ_SCOPE],
    description: "User mentions timeline.",
    inputSchema: {
      type: "object",
      properties: {
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
        max_results: { type: "integer", minimum: 10, maximum: 25 },
        pagination_token: { type: "string" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const xUserId = xUserIdFromConnection(conn);
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await userMentions(access, xUserId, {
        max_results: ctx.args.max_results != null ? Number(ctx.args.max_results) : undefined,
        pagination_token: ctx.args.pagination_token != null
          ? String(ctx.args.pagination_token)
          : undefined,
      });
    },
  },

  x_tweet_lookup: {
    scopes: [X_READ_SCOPE],
    description: "Look up posts by ID.",
    inputSchema: {
      type: "object",
      properties: {
        tweet_ids: { type: "array", items: { type: "string" } },
        tweet_id: { type: "string" },
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const ids: string[] = [];
      if (Array.isArray(ctx.args.tweet_ids)) {
        for (const id of ctx.args.tweet_ids) ids.push(String(id));
      }
      if (ctx.args.tweet_id != null) ids.push(String(ctx.args.tweet_id));
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await tweetLookup(access, ids);
    },
  },

  x_user_lookup: {
    scopes: [X_READ_SCOPE],
    description: "Look up user by username.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string" },
        handle: { type: "string" },
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const username = String(ctx.args.username ?? ctx.args.handle ?? "").trim();
      if (!username) throw new Error("username_required");
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await userLookup(access, username);
    },
  },

  x_bookmarks: {
    scopes: [X_READ_SCOPE],
    description: "Bookmarked posts for authenticated user of connection.",
    inputSchema: {
      type: "object",
      properties: {
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
        max_results: { type: "integer", minimum: 10, maximum: 25 },
        pagination_token: { type: "string" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const xUserId = xUserIdFromConnection(conn);
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await bookmarks(access, xUserId, {
        max_results: ctx.args.max_results != null ? Number(ctx.args.max_results) : undefined,
        pagination_token: ctx.args.pagination_token != null
          ? String(ctx.args.pagination_token)
          : undefined,
      });
    },
  },

  x_liked_tweets: {
    scopes: [X_READ_SCOPE],
    description: "Posts liked by the connected user.",
    inputSchema: {
      type: "object",
      properties: {
        connection_id: { type: "string", description: ACCOUNT_HELP },
        label: { type: "string", description: "The label of a connected account" },
        max_results: { type: "integer", minimum: 10, maximum: 25 },
        pagination_token: { type: "string" },
      },
    },
    async run(ctx) {
      const userId = ownerUserId(ctx);
      const sb = connectionsClient(ctx);
      const conn = await resolveXConnection(sb, {
        ...accountArgs(ctx.args),
        userId,
      });
      const xUserId = xUserIdFromConnection(conn);
      const { access } = await xAccessForConnection(ctx.serviceSb, conn.id);
      return await likedTweets(access, xUserId, {
        max_results: ctx.args.max_results != null ? Number(ctx.args.max_results) : undefined,
        pagination_token: ctx.args.pagination_token != null
          ? String(ctx.args.pagination_token)
          : undefined,
      });
    },
  },
};

const handler = createPlatformMcpHandler({
  serverName: "chytr-x",
  serverVersion: "1.0.0",
  fnName: "mcp-x",
  tools: TOOLS,
});

Deno.serve(handler);
