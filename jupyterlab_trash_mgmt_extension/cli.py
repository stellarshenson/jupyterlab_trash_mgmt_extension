"""jupyterlab-trash - inspect and manage the monitored trash folders directly on disk.

Works directly on disk with no running lab: no HTTP request, no server discovery and no
token are needed. The monitored trash folders are the built-in trashes (XDG trash, cache
trash and home trashes), the notebook root (WORKSPACE), c.TrashManagement.locations from
the Jupyter config files, and the extension settings volumes.
"""

import argparse
import os
import sys
from pathlib import Path

from jupyter_core.paths import jupyter_config_dir, jupyter_config_path
from traitlets.config import Config
from traitlets.config.loader import ConfigFileNotFound, JSONFileConfigLoader, PyFileConfigLoader

from . import TrashManagement, routes
from .settings import (
    merge_locations,
    read_settings,
    resolve_volumes,
    settings_path,
    user_settings_dir,
    write_volumes,
)

PROG = "jupyterlab-trash"

EPILOG = f"""
works directly on disk: no running lab, HTTP request or token is needed.
Results go to stdout and errors as one line on stderr prefixed '{PROG}: '.

environment:
  JUPYTERLAB_SETTINGS_DIR  user-settings folder holding the extension settings volumes
                           (default: <JUPYTER_CONFIG_DIR>/lab/user-settings)
  JUPYTER_SERVER_ROOT      notebook root when the config sets no ServerApp.root_dir
  JUPYTER_CONFIG_DIR       Jupyter config folder read for ServerApp and TrashManagement
  JUPYTER_CONFIG_PATH      extra config folders searched before JUPYTER_CONFIG_DIR
  XDG_DATA_HOME            data folder whose Trash subfolder is the XDG trash
  HOME                     home folder used for '~' expansion and the HOME trash label

exit status:
  0    done, including --help and 'volume add' of a volume already present
  1    action failed; stderr names the reason and nothing changed where it matters
  2    usage error: unknown command or flag, missing argument, empty volume path,
       'info --path' without '--source', or a bare call
  130  interrupted with Ctrl+C

examples:
  {PROG} info
  {PROG} restore report.txt --source WORKSPACE
  {PROG} volume add /mnt/nas
"""


def _say(message: str) -> None:
    """One line on stderr; stdout carries results only."""
    print(f"{PROG}: {message}", file=sys.stderr, flush=True)


def load_config() -> Config:
    """The merged traitlets config files, as JupyterLab and Jupyter Server load them."""
    paths = jupyter_config_path()
    config_dir = jupyter_config_dir()
    if config_dir not in paths:
        paths.insert(0, config_dir)
    merged = Config()
    for base in ('jupyter_config', 'jupyter_lab_config', 'jupyter_server_config'):
        layer = Config()
        for directory in reversed(paths):
            for loader_cls, suffix in ((PyFileConfigLoader, '.py'), (JSONFileConfigLoader, '.json')):
                loader = loader_cls(base + suffix, path=directory)
                try:
                    layer.merge(loader.load_config())
                except ConfigFileNotFound:
                    pass
                except Exception as error:
                    print(f'{PROG}: skipping {loader.full_filename}: {error}', file=sys.stderr)
        merged.merge(layer)
    return merged


def _server_root(config: Config) -> str:
    """The notebook root: ServerApp.root_dir, its deprecated alias, JUPYTER_SERVER_ROOT, then cwd."""
    server = config.get('ServerApp', {}) or {}
    root_value = server.get('root_dir') or server.get('notebook_dir')
    if root_value:
        return os.path.abspath(os.path.expanduser(str(root_value)))
    env_root = os.environ.get('JUPYTER_SERVER_ROOT')
    if env_root:
        return os.path.abspath(os.path.expanduser(env_root))
    return os.getcwd()


def _context() -> tuple[str, list[str], Path, list[str]]:
    """The notebook root, base locations, settings directory and merged monitored locations."""
    config = load_config()
    config_locations = TrashManagement(config=config).locations
    root_dir = _server_root(config)
    base = routes.resolve_locations(['.'] + list(config_locations), root_dir)
    settings_dir = user_settings_dir(config=config)
    locations = merge_locations(base, resolve_volumes(settings_dir, root_dir))
    return root_dir, base, settings_dir, locations


def _find_source(value: str, locations) -> tuple[dict | None, str | None]:
    """The source candidate for an exact id or unique label, or an error line."""
    candidates = routes.source_candidates(locations)
    for candidate in candidates:
        if candidate['id'] == value:
            return candidate, None
    matching = [candidate for candidate in candidates if candidate['label'] == value]
    if not matching:
        return None, f"unknown source '{value}' - run '{PROG} info' to list source ids"
    if len(matching) > 1:
        existing = [
            candidate for candidate in matching
            if routes.resolve_source(candidate) is not None
        ]
        if len(existing) == 1:
            return existing[0], None
        if len(existing) > 1:
            matching = existing
        ids = ', '.join(candidate['id'] for candidate in matching)
        return None, f"source '{value}' matches several sources ({ids}) - use a source id"
    return matching[0], None


def _source_identity(candidate: dict) -> tuple[str, str, str]:
    """Label, id and trash folder of a source candidate."""
    directory = routes.resolve_source(candidate)
    return candidate['label'], candidate['id'], str(directory or candidate['path'])


def _print_source(label: str, source_id: str, counts: dict, location: str) -> None:
    fields = ['SOURCE', label, source_id]
    total = counts.get('total_size_formatted', counts['total_size'])
    fields.extend([str(counts['item_count']), total, location])
    print('\t'.join(fields))


def _print_items(body: dict) -> None:
    for item in body.get('items', []):
        if item['is_symlink']:
            kind = 'symlink'
        elif item['is_dir']:
            kind = 'folder'
        else:
            kind = 'file'
        print('\t'.join((
            'ITEM', item['trash_path'], kind, item['size_formatted'],
            item['deletion_date'], item['original_path'],
        )))


def cmd_info(args: argparse.Namespace) -> int:
    root_dir, base, settings_dir, locations = _context()
    if args.path is not None and args.source is None:
        _say("--path requires --source - pass --source with the source holding the folder")
        return 2
    if args.source is not None:
        candidate, error = _find_source(args.source, locations)
        if error:
            _say(error)
            return 1
        label, source_id, location = _source_identity(candidate)
        folder = '' if args.path is None else args.path
        status, body = routes.collect_source_listing(source_id, folder, locations)
        if status is not None:
            _say(f"{label} ({source_id}): {body.get('error', f'status {status}')}")
            return 1
        _print_source(label, source_id, body, location)
        _print_items(body)
        return 0
    code = 0
    for entry in routes.collect_sources(locations):
        status, body = routes.collect_source_listing(entry['id'], '', locations)
        if status is not None:
            _say(f"{entry['label']} ({entry['id']}): {body.get('error', f'status {status}')}")
            code = 1
            continue
        _print_source(entry['label'], entry['id'], entry, entry['location'])
        _print_items(body)
    return code


def cmd_restore(args: argparse.Namespace) -> int:
    root_dir, base, settings_dir, locations = _context()
    source_id = None
    if args.source is not None:
        candidate, error = _find_source(args.source, locations)
        if error:
            _say(error)
            return 1
        source_id = candidate['id']
    status, body = routes.restore_item(args.item, source_id, locations)
    if status is not None:
        _say(body.get('error', f'request failed with status {status}'))
        return 1
    print(f"restored {body['restored_to']}")
    return 0


def cmd_delete(args: argparse.Namespace) -> int:
    root_dir, base, settings_dir, locations = _context()
    source_id = None
    if args.source is not None:
        candidate, error = _find_source(args.source, locations)
        if error:
            _say(error)
            return 1
        source_id = candidate['id']
    status, body = routes.delete_item(args.item, source_id, locations)
    if status is not None or not body.get('success'):
        _say(body.get('error', 'delete failed'))
        return 1
    print(f"deleted {args.item}")
    return 0


def cmd_empty(args: argparse.Namespace) -> int:
    root_dir, base, settings_dir, locations = _context()
    candidate = None
    if args.source is not None:
        candidate, error = _find_source(args.source, locations)
        if error:
            _say(error)
            return 1
        status, body = routes.empty_trash('source', locations=locations, source_id=candidate['id'])
    else:
        status, body = routes.empty_trash('all', locations=locations)
    if status is not None:
        _say(body.get('error', f'request failed with status {status}'))
        return 1

    failures = []
    if candidate is not None:
        label, source_id = candidate['label'], candidate['id']
        line = [label, source_id, f"{body.get('deleted_count', 0)} deleted"]
        if 'left_count' in body:
            line.append(f"{body['left_count']} left")
        print('\t'.join(line))
        failures.extend(f"{label} ({source_id}): {error}" for error in body.get('errors', []))
    else:
        for entry in body.get('sources', []):
            line = [entry['label'], entry['id'], f"{entry.get('deleted_count', 0)} deleted"]
            if 'left_count' in entry:
                line.append(f"{entry['left_count']} left")
            print('\t'.join(line))
            failures.extend(
                f"{entry['label']} ({entry['id']}): {error}"
                for error in entry.get('errors', [])
            )
        failures.extend(str(error) for error in body.get('errors', []))
    if 'left_count' in body:
        print(f"left {body['left_count']}")
    for failure in failures:
        _say(failure)
    if failures or body.get('success') is False:
        return 1
    return 0


def cmd_volume_list(args: argparse.Namespace) -> int:
    root_dir, base, settings_dir, _ = _context()
    settings_locations = resolve_volumes(settings_dir, root_dir)
    for row in routes.monitored_volumes(base, settings_locations):
        print(f"{row['label']}\t{row['location']}\t{row['origin']}")
    return 0


def _strict_volumes(settings_dir) -> tuple[list[str], Path]:
    settings_file = settings_path(settings_dir)
    data = read_settings(settings_file)
    volumes = data.get('volumes', [])
    if not isinstance(volumes, list) or not all(isinstance(item, str) for item in volumes):
        raise ValueError("'volumes' must be a list of strings")
    return volumes, settings_file


def cmd_volume_add(args: argparse.Namespace) -> int:
    if not args.path.strip():
        _say("volume path is empty")
        return 2
    root_dir, base, settings_dir, _ = _context()
    path = routes.resolve_locations([args.path], root_dir)[0]
    settings_file = settings_path(settings_dir)
    try:
        volumes, settings_file = _strict_volumes(settings_dir)
    except (ValueError, OSError) as error:
        _say(f"{settings_file}: {error}")
        return 1
    if path in routes.resolve_locations(volumes, root_dir):
        print(f"already in extension settings: {path}")
        return 0
    try:
        write_volumes(settings_dir, [*volumes, path])
    except (ValueError, OSError) as error:
        _say(f"{settings_file}: {error}")
        return 1
    print(f"added {path}")
    return 0


def cmd_volume_remove(args: argparse.Namespace) -> int:
    if not args.path.strip():
        _say("volume path is empty")
        return 2
    root_dir, base, settings_dir, _ = _context()
    path = routes.resolve_locations([args.path], root_dir)[0]
    fixed = {row['location'] for row in routes.monitored_volumes(base, [])}
    if path in fixed:
        _say(f"cannot remove {path}: fixed by the JupyterLab base config; it stays monitored")
        return 1
    settings_file = settings_path(settings_dir)
    try:
        volumes, settings_file = _strict_volumes(settings_dir)
    except (ValueError, OSError) as error:
        _say(f"{settings_file}: {error}")
        return 1
    resolved = routes.resolve_locations(volumes, root_dir)
    kept = [raw for raw, candidate in zip(volumes, resolved) if candidate != path]
    if len(kept) == len(volumes):
        _say(f"{path} is not in the extension settings volumes - run '{PROG} volume list'")
        return 1
    try:
        write_volumes(settings_dir, kept)
    except (ValueError, OSError) as error:
        _say(f"{settings_file}: {error}")
        return 1
    print(f"removed {path}")
    return 0


def _sub(sub: argparse._SubParsersAction, name: str, help_: str, description: str,
         examples: str) -> argparse.ArgumentParser:
    """Add a subcommand with prose under its usage line and examples under its options."""
    return sub.add_parser(
        name, help=help_, description=description.strip("\n"),
        epilog="examples:\n" + examples.strip("\n"),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )


def build_parser() -> argparse.ArgumentParser:
    """The parser of the whole CLI; every level has prose, help on every flag and examples."""
    parser = argparse.ArgumentParser(
        prog=PROG, description=__doc__, epilog=EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(
        dest="command", required=True, metavar="COMMAND", help="command to run"
    )

    p = _sub(sub, "info", "list monitored trash sources and their items", """
Lists the monitored trash sources and the items in their trash folders without changing
anything. Output lines are tab-separated with no header. SOURCE lines carry label, source
id, item count, total size and trash folder; ITEM lines carry the trash path, type
(symlink, folder or file), formatted size, deletion date and original path. Without
--source every source is listed; with --source only that source. With --path, which
requires --source, entries inside that trashed folder are listed instead of the top level
and the SOURCE count and total cover the listed folder. Errors go to stderr and exit 1.
""", """
  jupyterlab-trash info
  jupyterlab-trash info --source xdg
  jupyterlab-trash info --source WORKSPACE --path folder
""")
    p.add_argument("--source", metavar="SOURCE",
                   help="source id or unique source label printed by info (default: all sources)")
    p.add_argument("--path", metavar="TRASH_PATH",
                   help="trash path of a trashed folder to list inside; requires --source")
    p.set_defaults(func=cmd_info)

    p = _sub(sub, "restore", "restore a trashed item to its original path", """
Restores one trashed item to its recorded original path and prints 'restored <path>' on
stdout. ITEM is the trash path that info prints, for example report.txt or folder/file.txt,
never the original path. Restoring a folder moves the whole tree; restoring a nested item
recreates its parent folders and leaves the rest of the trashed folder in place. Fails
without changing anything when the item is missing, the trash path is invalid or the
original path already exists. Errors go to stderr. Default source: xdg.
""", """
  jupyterlab-trash restore report.txt
  jupyterlab-trash restore folder/report.txt --source WORKSPACE
  jupyterlab-trash restore note.txt --source xdg
""")
    p.add_argument("item", metavar="ITEM",
                   help="trash path as printed by info, relative to the trash files folder; never the original path")
    p.add_argument("--source", metavar="SOURCE",
                   help="source id or unique source label holding the item (default: xdg)")
    p.set_defaults(func=cmd_restore)

    p = _sub(sub, "delete", "permanently delete a trashed item", """
Permanently deletes one trashed item with no prompt; this cannot be undone. Prints
'deleted <ITEM>' on stdout. ITEM is the trash path that info prints, for example
report.txt or folder/file.txt, never the original path. A folder is removed with
everything inside it. Fails without changing anything when the item is missing, the trash
path is invalid or the source is unknown; errors go to stderr. Default source: xdg.
""", """
  jupyterlab-trash delete report.txt
  jupyterlab-trash delete folder --source WORKSPACE
  jupyterlab-trash delete old.log --source xdg
""")
    p.add_argument("item", metavar="ITEM",
                   help="trash path as printed by info, relative to the trash files folder; never the original path; permanently removed and cannot be undone")
    p.add_argument("--source", metavar="SOURCE",
                   help="source id or unique source label holding the item (default: xdg)")
    p.set_defaults(func=cmd_delete)

    p = _sub(sub, "empty", "empty every monitored trash or one source", """
Permanently empties trash folders with no prompt; this cannot be undone. Without --source
it empties every existing monitored source; with --source only that source. For each
emptied source it prints tab-separated label, source id and '<count> deleted', adding
'<left> left' when the server reports a left count, and a final 'left <n>' line for a
reported total. A source that fails prints its error on stderr and keeps its entries; the
command still prints counts for all sources and then exits 1.
""", """
  jupyterlab-trash empty
  jupyterlab-trash empty --source xdg
  jupyterlab-trash empty --source HOME
""")
    p.add_argument("--source", metavar="SOURCE",
                   help="source id or unique source label to empty (default: all monitored sources)")
    p.set_defaults(func=cmd_empty)

    volume = _sub(sub, "volume", "list, add or remove monitored volumes", """
A monitored volume is a folder whose .Trash-<uid> or .Trash/<uid> trash folder is
monitored in addition to the built-in trashes and the base locations from the JupyterLab
config. Changes go to the extension settings file and take effect on the next request or
reload, with no server restart. Run one of its subcommands; results go to stdout and
errors go to stderr.
""", """
  jupyterlab-trash volume list
  jupyterlab-trash volume add /mnt/nas
  jupyterlab-trash volume remove /mnt/nas
""").add_subparsers(
        dest="volume_command", required=True, metavar="COMMAND", help="volume command to run"
    )

    p = _sub(volume, "list", "list monitored volumes with label and origin", """
Prints every monitored volume as tab-separated label, location and origin with no header.
Built-in trashes come first (the XDG trash always, then existing cache and home trashes),
then configured locations in order. Origin is 'base config' for built-in trashes and the
base config locations, or 'extension settings' for volumes from the extension settings. A
path in both is printed once with origin 'base config'. Reads no trash contents and
changes nothing.
""", """
  jupyterlab-trash volume list
""")
    p.set_defaults(func=cmd_volume_list)

    p = _sub(volume, "add", "add a monitored volume to the extension settings", """
Adds PATH to the extension settings volumes. PATH is expanded ('~' and relative paths
resolve against the notebook root) and stored as an absolute path. Prints 'added <path>',
or 'already in extension settings: <path>' and exits 0 without writing when the resolved
path is already present. A malformed settings file is reported on stderr with its path and
left unchanged (exit 1). The change takes effect on the next request or reload.
""", """
  jupyterlab-trash volume add /mnt/nas
  jupyterlab-trash volume add /data
""")
    p.add_argument("path", metavar="PATH",
                   help="volume folder whose .Trash-<uid> or .Trash/<uid> trash folder is monitored")
    p.set_defaults(func=cmd_volume_add)

    p = _sub(volume, "remove", "remove a monitored volume from the extension settings", """
Removes PATH from the extension settings volumes. PATH is resolved like 'volume add'. A
base location from the JupyterLab config or a built-in trash cannot be removed: the
command prints a reason on stderr and exits 1 without writing. Prints 'removed <path>' on
stdout on success; exits 1 when PATH is not in the extension settings volumes. A malformed
settings file is reported on stderr with its path and left unchanged.
""", """
  jupyterlab-trash volume remove /mnt/nas
  jupyterlab-trash volume remove /data
""")
    p.add_argument("path", metavar="PATH",
                   help="monitored volume folder to stop monitoring; must come from the extension settings")
    p.set_defaults(func=cmd_volume_remove)

    return parser


def main(argv: list[str] | None = None) -> int:
    """Run the CLI and return its exit status."""
    argv = sys.argv[1:] if argv is None else list(argv)
    parser = build_parser()
    if not argv:
        parser.print_help(sys.stderr)
        return 2
    try:
        args = parser.parse_args(argv)
        return args.func(args)
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
