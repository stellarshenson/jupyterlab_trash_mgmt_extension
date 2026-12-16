---
name: jupyterlab-trash-mgmt-extension
description: Manages the JupyterLab trash of jupyterlab_trash_mgmt_extension through the jupyterlab-trash CLI. Use when the user asks to inspect trash contents, restore a deleted file or folder, permanently delete a trashed item, empty a trash, or add or remove a monitored trash volume.
---

# jupyterlab-trash

Works directly on disk, no running lab needed. Read `jupyterlab-trash --help` and `jupyterlab-trash <command> --help` first.

## Rules

- Ask user before `delete` or `empty`: permanent, no prompt, cannot undo.
- Name item by trash path `info` prints, never original path.
- Pass `--source` with source id or unique label from `info` for item in another source.
- When original path exists, `restore` fails: ask user which to keep, never delete existing path.
- Read stderr before retrying: failed `restore`, `delete` or `volume` changes nothing.
- Use `volume add` or `volume remove`, never edit settings file by hand: CLI resolves paths and preserves other keys.
- Volume changes apply on next request or reload; no server restart.
- `volume remove` refuses locations fixed by base config; they stay monitored.
- `info` lists top-level items only; pass `--source` and `--path` to list items inside a trashed folder.

<!-- improved 2026-12-16 | body 192→210w / 18→22L | benchmark n/a (not-requested) | via improve-skill -->
