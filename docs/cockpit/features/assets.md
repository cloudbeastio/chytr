---
title: Assets
description: Marketing files with versions, so the bytes live once and the identity stays stable.
keywords: assets, files, versions, images, video, marketing_asset_create, marketing_media_publish, file_reserve, file_commit
section: features
order: 13
status: published
unlisted: false
---

# Assets

## What it does

Assets give a marketing file a stable name and a version history, so a one-pager can be updated without losing the copy you already shared.

Open **Assets** (`/assets`). You create an asset identity, then add versions that point at a committed file. The bytes are a file row. The asset is the name, kind, and current version. Sharing is recorded. It is not sent. The content calendar is a different list on [Content](/docs/cockpit/features/content).

The screen only calls the session API. Agents use the same file and asset tools, and the board shows the rows those tools write.

## Put an image or video in a post

Posts do not read from Assets. They read from a separate private store, and an agent copies a file there with `marketing_media_publish`:

1. `file_reserve` with the hash, name, size, domain and family of the file.
2. Upload the bytes to the returned `upload_url`.
3. `file_commit`.
4. `marketing_media_publish` with the `file_id` and a `dest_path`.
5. Pass the returned `media_ref` in `media_refs` when you draft the post with `content_item_draft`.

```json
{
  "tool": "marketing_media_publish",
  "arguments": {
    "file_id": "<file id>",
    "dest_path": "images/january-launch.png"
  }
}
```

```json
{
  "ok": true,
  "status": "created",
  "storage_path": "images/january-launch.png",
  "media_ref": { "storage_path": "images/january-launch.png", "mime": "image/png" }
}
```

- **Files:** PNG, JPG, GIF, WebP or MP4, up to 15 MB. X has lower limits for some types.
- **Path:** starts with `images/`, `memes/` or `video/`, lowercase, with the extension of the file type.
- **Replacing:** a file already at that path is replaced, also when a scheduled post uses it. Pass `overwrite: false` to be refused with `exists` instead.
- **Access:** a token with `marketing:media:write`, and a file that belongs to the token's owner.

Copying a file does not post anything. The post still needs approval; see [Content](/docs/cockpit/features/content).

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `file_reserve` | `files:write` | Reserve a file row and an upload URL, deduped by hash |
| `file_commit` | `files:write` | Mark the upload ready |
| `file_signed_url` | `files:read` | Short-lived download URL |
| `marketing_asset_create` | `files:write` | Create the asset identity |
| `marketing_asset_version_add` | `files:write` | Add a version that points at a committed file |
| `marketing_asset_list` | `files:read` | List assets |
| `marketing_asset_get` | `files:read` | One asset and its versions |
| `marketing_asset_set_current` | `files:write` | Point the asset at a version |
| `marketing_media_publish` | `marketing:media:write` | Copy a committed image or video to where posts read it. Token only |
| `file_link` | `files:write` | Link a file to a record |
| `files_for_entity` | `files:read` | Files on a record |

`file_share_record` records a share. It does not deliver the file.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/assets` | List or create an asset |
| `GET`, `PATCH` | `/cockpit/api/assets/:id` | Read or update one asset |
| `POST` | `/cockpit/api/assets/:id/versions` | Add a version |
| `POST` | `/cockpit/api/assets/:id/current` | Set the current version |
| `GET` | `/cockpit/api/brands` | Brand picker on the create form |
| `GET`, `POST` | `/cockpit/api/files` | File metadata |
| `GET` | `/cockpit/api/files/:id/url` | Short-lived download URL |

## Permissions

Token scopes come from one permission-set layer. Reads need `files:read`. Writes, including asset create and version add, need `files:write`. Copying media for posts needs `marketing:media:write`. These writes are token-only on the MCP path. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `marketing_asset_create` after `file_commit` has a file id, then add a version.

```json
{
  "tool": "marketing_asset_create",
  "arguments": {
    "title": "Data quality one-pager",
    "slug": "data-quality-one-pager",
    "kind": "one-pager"
  }
}
```

Expected result: an asset row with no current file yet. `marketing_asset_version_add` with that asset id and a committed `file_id` attaches version 1. `marketing_asset_list` then returns the title. The bytes are never inlined in the tool result.

```json
{
  "ok": true,
  "title": "Data quality one-pager",
  "slug": "data-quality-one-pager"
}
```
