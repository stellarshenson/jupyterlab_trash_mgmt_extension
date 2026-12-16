"""Tests for the jupyterlab-trash CLI, its settings and the agent skill."""

import argparse
import json
import os
import re
import shlex
import tomllib
from importlib.metadata import EntryPoint
from pathlib import Path

import pytest

from jupyterlab_trash_mgmt_extension import cli, routes, settings

from .test_routes import add_trash_item, make_trash

ROOT = Path(__file__).resolve().parents[2]
NAMESPACE = "jupyterlab-trash-mgmt-extension"
UID = os.getuid()


def strip_ansi(text: str) -> str:
    return re.sub(r"\x1b\[[0-9;]*m", "", text)


def run_cli(capsys, *argv):
    """Run the CLI in-process and return its exit code, stdout and stderr."""
    capsys.readouterr()
    try:
        code = cli.main(list(argv))
    except SystemExit as error:
        code = error.code
    out, err = capsys.readouterr()
    return code, out, err


def write_config(directory, name: str, content: str) -> Path:
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    path.write_text(content)
    return path


def write_settings(settings_dir, text: str) -> Path:
    path = settings.settings_path(settings_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def settings_data(settings_dir) -> dict:
    return settings.read_settings(settings.settings_path(settings_dir))


def dash_trash(location) -> Path:
    return make_trash(Path(location) / f".Trash-{UID}")


def add_trash_folder(
    trash: Path, name: str, original_path: str, date: str = "2024-01-14T09:00:00"
) -> Path:
    folder = trash / "files" / name
    folder.mkdir(parents=True)
    (trash / "info" / f"{name}.trashinfo").write_text(
        f"[Trash Info]\nPath={original_path}\nDeletionDate={date}\n"
    )
    return folder


def snapshot_tree(*roots) -> dict:
    snapshot = {}
    for root in roots:
        root = Path(root)
        if not root.exists():
            continue
        for path in sorted(root.rglob("*")):
            key = f"{root}:{path.relative_to(root)}"
            if path.is_symlink():
                value = ("symlink", os.readlink(path))
            elif path.is_dir():
                value = ("dir", None)
            else:
                value = ("file", path.read_bytes())
            snapshot[key] = value
    return snapshot


def parser_for(path) -> argparse.ArgumentParser:
    parser = cli.build_parser()
    for name in path:
        sub = next(
            action for action in parser._actions
            if isinstance(action, argparse._SubParsersAction)
        )
        parser = sub.choices[name]
    return parser


def examples_from_help(out: str) -> list[str]:
    lines = strip_ansi(out).splitlines()
    start = next(index for index, line in enumerate(lines) if line.strip() == "examples:")
    return [line.strip() for line in lines[start + 1:] if line.strip()]


@pytest.fixture
def cli_env(tmp_path, monkeypatch):
    """Isolate every CLI test from the host trashes, settings, config and root."""
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    config_dir = tmp_path / "config"
    settings_dir = tmp_path / "user-settings"
    homes = tmp_path / "homes"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.setenv("JUPYTER_CONFIG_DIR", str(config_dir))
    monkeypatch.setenv("JUPYTERLAB_SETTINGS_DIR", str(settings_dir))
    monkeypatch.setenv("JUPYTER_SERVER_ROOT", str(workspace))
    monkeypatch.delenv("JUPYTER_CONFIG_PATH", raising=False)
    monkeypatch.setattr(routes, "HOMES_ROOT", homes)
    monkeypatch.setattr(cli, "jupyter_config_path", lambda: [str(config_dir)])
    return {
        "home": home,
        "xdg_data": tmp_path,
        "config_dir": config_dir,
        "settings_dir": settings_dir,
        "homes": homes,
        "workspace": workspace,
    }


def test_acc_cli_113_the_project_declares_the_command():
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text())
    value = pyproject["project"]["scripts"]["jupyterlab-trash"]
    assert value == "jupyterlab_trash_mgmt_extension.cli:main"
    entry = EntryPoint(name="jupyterlab-trash", value=value, group="console_scripts")
    assert entry.load() is cli.main


@pytest.mark.parametrize(
    "path",
    [
        ["info"],
        ["restore"],
        ["delete"],
        ["empty"],
        ["volume"],
        ["volume", "list"],
        ["volume", "add"],
        ["volume", "remove"],
    ],
)
def test_acc_cli_113_every_command_help(cli_env, capsys, path):
    code, out, err = run_cli(capsys, *path, "--help")
    assert code == 0
    assert err == ""
    text = strip_ansi(out)
    assert "usage:" in text
    parser = parser_for(path)
    assert parser.description
    assert parser.description.splitlines()[0].strip() in text
    assert "examples:" in text
    for action in parser._actions:
        if action.dest == "help":
            continue
        assert action.help and action.help is not argparse.SUPPRESS
    examples = examples_from_help(out)
    assert examples
    root_parser = cli.build_parser()
    for example in examples:
        tokens = shlex.split(example)
        assert tokens[0] == cli.PROG
        root_parser.parse_args(tokens[1:])


def test_acc_cli_113_top_help_lists_every_subcommand_and_exit_codes(cli_env, capsys):
    code, out, err = run_cli(capsys, "--help")
    assert code == 0
    assert err == ""
    text = strip_ansi(out)
    assert "usage:" in text
    for command in ("info", "restore", "delete", "empty", "volume"):
        assert re.search(rf"^\s+{command}\s", text, re.M)
    assert "no running lab" in text
    assert "examples:" in text
    assert "environment:" in text
    assert "exit status:" in text
    for env_var in (
        "JUPYTERLAB_SETTINGS_DIR",
        "JUPYTER_SERVER_ROOT",
        "JUPYTER_CONFIG_DIR",
        "JUPYTER_CONFIG_PATH",
        "XDG_DATA_HOME",
        "HOME",
    ):
        assert env_var in text
    for status_code in ("0", "1", "2", "130"):
        assert re.search(rf"^  {status_code}\s", text, re.M)


def test_acc_cli_113_bare_call_exits_2(cli_env, capsys):
    code, out, err = run_cli(capsys)
    assert code == 2
    assert out == ""
    assert "usage:" in strip_ansi(err)


async def test_acc_cli_114_info_matches_sources_and_list(
    cli_env, jp_fetch, jp_serverapp, trash_dir, tmp_path, monkeypatch, capsys
):
    monkeypatch.setenv("JUPYTER_SERVER_ROOT", jp_serverapp.root_dir)
    add_trash_item(
        trash_dir, "report.txt", str(tmp_path / "docs" / "report.txt"), "hello world"
    )
    folder = add_trash_folder(
        trash_dir, "folder", str(tmp_path / "docs" / "folder"), "2024-01-14T09:00:00"
    )
    (folder / "nested.txt").write_text("nested")
    link_target = tmp_path / "docs" / "target.txt"
    os.symlink(link_target, trash_dir / "files" / "link")
    (trash_dir / "info" / "link.trashinfo").write_text(
        f"[Trash Info]\nPath={link_target}\nDeletionDate=2024-01-13T08:00:00\n"
    )
    cache = make_trash(cli_env["homes"] / "cache")
    add_trash_item(cache, "cached.bin", "/home/cache/cached.bin", "1234567890")
    root_trash = dash_trash(jp_serverapp.root_dir)
    add_trash_item(root_trash, "root.txt", str(Path(jp_serverapp.root_dir) / "root.txt"), "r")

    sources_response = await jp_fetch(NAMESPACE, "sources")
    server_sources = json.loads(sources_response.body)
    listings = {}
    for source in server_sources:
        response = await jp_fetch(NAMESPACE, "list", params={"source": source["id"]})
        listings[source["id"]] = json.loads(response.body)

    code, out, err = run_cli(capsys, "info")
    assert code == 0
    assert err == ""

    source_rows = {}
    item_rows = {}
    current = None
    for line in out.splitlines():
        fields = line.split("\t")
        if fields[0] == "SOURCE":
            assert len(fields) == 6
            _, label, source_id, count, total, location = fields
            current = source_id
            source_rows[source_id] = (label, count, total, location)
        elif fields[0] == "ITEM":
            assert len(fields) == 6
            _, trash_path, kind, size, date, original = fields
            item_rows.setdefault(current, {})[trash_path] = (kind, size, date, original)
        else:
            pytest.fail(f"unexpected info line: {line!r}")

    assert [s["id"] for s in server_sources] == ["xdg", "cache", f"location:{root_trash}"]
    assert list(source_rows) == [s["id"] for s in server_sources]
    for source in server_sources:
        assert source_rows[source["id"]] == (
            source["label"],
            str(source["item_count"]),
            source["total_size"],
            source["location"],
        )
        body = listings[source["id"]]
        expected_paths = {item["trash_path"] for item in body["items"]}
        assert set(item_rows.get(source["id"], {})) == expected_paths
        for item in body["items"]:
            kind = "symlink" if item["is_symlink"] else "folder" if item["is_dir"] else "file"
            assert item_rows[source["id"]][item["trash_path"]] == (
                kind,
                item["size_formatted"],
                item["deletion_date"],
                item["original_path"],
            )

    kinds = {row[0] for rows in item_rows.values() for row in rows.values()}
    assert {"file", "folder", "symlink"} <= kinds


def test_acc_cli_114_info_changes_nothing(cli_env, trash_dir, capsys):
    add_trash_item(trash_dir, "note.txt", str(cli_env["workspace"] / "note.txt"), "hello")
    folder = add_trash_folder(
        trash_dir, "folder", str(cli_env["workspace"] / "folder")
    )
    (folder / "inside.txt").write_text("x")
    cache = make_trash(cli_env["homes"] / "cache")
    add_trash_item(cache, "cached.txt", "/home/cache/cached.txt", "abc")
    before = snapshot_tree(trash_dir, cache)

    code, out, err = run_cli(capsys, "info")

    assert code == 0
    assert err == ""
    assert "SOURCE\t" in out and "ITEM\t" in out
    assert snapshot_tree(trash_dir, cache) == before


def test_acc_cli_114_info_path_prints_six_source_fields(cli_env, trash_dir, capsys):
    folder = add_trash_folder(
        trash_dir, "folder", str(cli_env["workspace"] / "folder")
    )
    (folder / "inner.txt").write_text("inner")

    code, out, err = run_cli(capsys, "info", "--source", "xdg", "--path", "folder")

    assert code == 0
    assert err == ""
    lines = [line.split("\t") for line in out.splitlines()]
    assert all(len(fields) == 6 for fields in lines)
    source = lines[0]
    assert source[0] == "SOURCE"
    assert source[1:4] == [str(trash_dir), "xdg", "1"]
    assert source[4] == "5 B"
    assert source[5] == os.path.realpath(trash_dir)
    items = [fields for fields in lines if fields[0] == "ITEM"]
    assert [fields[1] for fields in items] == ["folder/inner.txt"]


def test_acc_cli_115_restore_file(cli_env, trash_dir, tmp_path, capsys):
    original = tmp_path / "original" / "file.txt"
    add_trash_item(trash_dir, "file.txt", str(original), "restored content")

    code, out, err = run_cli(capsys, "restore", "file.txt")

    assert code == 0
    assert err == ""
    assert out == f"restored {original}\n"
    assert original.read_text() == "restored content"
    assert not (trash_dir / "files" / "file.txt").exists()
    assert not (trash_dir / "info" / "file.txt.trashinfo").exists()


def test_acc_cli_116_restore_folder(cli_env, trash_dir, tmp_path, capsys):
    original = tmp_path / "restored" / "folder"
    folder = add_trash_folder(trash_dir, "folder", str(original))
    (folder / "sub").mkdir()
    (folder / "sub" / "inner.txt").write_text("inner")
    (folder / "top.txt").write_text("top")

    code, out, err = run_cli(capsys, "restore", "folder")

    assert code == 0
    assert err == ""
    assert out == f"restored {original}\n"
    assert (original / "top.txt").read_text() == "top"
    assert (original / "sub" / "inner.txt").read_text() == "inner"
    assert not folder.exists()
    assert not (trash_dir / "info" / "folder.trashinfo").exists()


def test_acc_cli_117_restore_nested_file(cli_env, trash_dir, tmp_path, capsys):
    original_folder = tmp_path / "docs" / "folder"
    folder = add_trash_folder(trash_dir, "folder", str(original_folder))
    (folder / "one.txt").write_text("one")
    (folder / "two.txt").write_text("two")

    code, out, err = run_cli(capsys, "restore", "folder/one.txt")

    assert code == 0
    assert err == ""
    assert out == f"restored {original_folder / 'one.txt'}\n"
    assert (original_folder / "one.txt").read_text() == "one"
    assert not (folder / "one.txt").exists()
    assert (folder / "two.txt").read_text() == "two"
    assert (trash_dir / "info" / "folder.trashinfo").exists()


def test_acc_cli_117_restore_nested_subfolder(cli_env, trash_dir, tmp_path, capsys):
    original_folder = tmp_path / "docs" / "folder"
    folder = add_trash_folder(trash_dir, "folder", str(original_folder))
    (folder / "sub").mkdir()
    (folder / "sub" / "deep.txt").write_text("deep")
    (folder / "keep.txt").write_text("keep")

    code, out, err = run_cli(capsys, "restore", "folder/sub")

    assert code == 0
    assert err == ""
    assert out == f"restored {original_folder / 'sub'}\n"
    assert (original_folder / "sub" / "deep.txt").read_text() == "deep"
    assert (folder / "keep.txt").read_text() == "keep"
    assert not (folder / "sub").exists()
    assert (trash_dir / "info" / "folder.trashinfo").exists()


def test_acc_cli_118_delete_file(cli_env, trash_dir, tmp_path, capsys):
    add_trash_item(trash_dir, "file.txt", str(tmp_path / "original" / "file.txt"), "bye")

    code, out, err = run_cli(capsys, "delete", "file.txt")

    assert code == 0
    assert err == ""
    assert out == "deleted file.txt\n"
    assert not (trash_dir / "files" / "file.txt").exists()
    assert not (trash_dir / "info" / "file.txt.trashinfo").exists()
    assert list((trash_dir / "files").iterdir()) == []
    code, out, err = run_cli(capsys, "info", "--source", "xdg")
    assert code == 0
    assert err == ""
    assert "ITEM\t" not in out
    source_line = next(
        line for line in out.splitlines() if line.startswith("SOURCE\t")
    ).split("\t")
    assert source_line[3] == "0"


def test_acc_cli_119_delete_folder(cli_env, trash_dir, tmp_path, capsys):
    original = tmp_path / "original" / "folder"
    folder = add_trash_folder(trash_dir, "folder", str(original))
    (folder / "sub").mkdir()
    (folder / "sub" / "deep.txt").write_text("deep")
    (folder / "top.txt").write_text("top")

    code, out, err = run_cli(capsys, "delete", "folder")

    assert code == 0
    assert err == ""
    assert out == "deleted folder\n"
    assert not folder.exists()
    assert not (trash_dir / "info" / "folder.trashinfo").exists()
    assert list((trash_dir / "files").iterdir()) == []
    code, out, err = run_cli(capsys, "info", "--source", "xdg")
    assert code == 0
    assert "ITEM\t" not in out


def test_acc_cli_120_empty_source_and_all(cli_env, trash_dir, capsys):
    add_trash_item(trash_dir, "a.txt", str(cli_env["workspace"] / "a.txt"), "a")
    add_trash_item(trash_dir, "b.txt", str(cli_env["workspace"] / "b.txt"), "bb")
    cache = make_trash(cli_env["homes"] / "cache")
    add_trash_item(cache, "cached.txt", "/home/cache/cached.txt", "abc")

    code, out, err = run_cli(capsys, "empty", "--source", "cache")

    assert code == 0
    assert err == ""
    rows = [line.split("\t") for line in out.splitlines() if line]
    assert rows == [[str(cache), "cache", "1 deleted"]]
    assert list((cache / "files").iterdir()) == []
    assert list((cache / "info").iterdir()) == []
    assert sorted(p.name for p in (trash_dir / "files").iterdir()) == ["a.txt", "b.txt"]

    code, out, err = run_cli(capsys, "empty")

    assert code == 0
    assert err == ""
    rows = [line.split("\t") for line in out.splitlines() if line]
    by_id = {row[1]: row for row in rows}
    assert set(by_id) == {"xdg", "cache"}
    assert by_id["xdg"] == [str(trash_dir), "xdg", "2 deleted"]
    assert by_id["cache"] == [str(cache), "cache", "0 deleted"]
    for trash in (trash_dir, cache):
        assert list((trash / "files").iterdir()) == []
        assert list((trash / "info").iterdir()) == []


def test_acc_cli_120_empty_prints_left_count_when_reported(
    cli_env, monkeypatch, capsys
):
    monkeypatch.setenv("XDG_DATA_HOME", str(cli_env["home"] / ".local" / "share"))
    calls = []

    def fake_empty(scope, workspace_root=None, locations=(), source_id=None):
        calls.append((scope, source_id))
        if scope == "source":
            return None, {"success": True, "deleted_count": 1, "left_count": 0}
        return None, {
            "success": True,
            "deleted_count": 3,
            "left_count": 2,
            "sources": [
                {
                    "id": "xdg",
                    "label": "HOME",
                    "deleted_count": 2,
                    "left_count": 1,
                    "errors": [],
                },
                {
                    "id": "cache",
                    "label": "/home/cache",
                    "deleted_count": 1,
                    "errors": [],
                },
            ],
        }

    monkeypatch.setattr(routes, "empty_trash", fake_empty)

    code, out, err = run_cli(capsys, "empty", "--source", "xdg")
    assert code == 0
    assert err == ""
    assert out.splitlines() == ["HOME\txdg\t1 deleted\t0 left", "left 0"]
    assert calls[-1] == ("source", "xdg")

    code, out, err = run_cli(capsys, "empty")
    assert code == 0
    assert err == ""
    assert out.splitlines() == [
        "HOME\txdg\t2 deleted\t1 left",
        "/home/cache\tcache\t1 deleted",
        "left 2",
    ]
    assert calls[-1] == ("all", None)

    def fake_no_left(scope, workspace_root=None, locations=(), source_id=None):
        if scope == "source":
            return None, {"success": True, "deleted_count": 0}
        return None, {
            "success": True,
            "deleted_count": 0,
            "sources": [
                {"id": "xdg", "label": "HOME", "deleted_count": 0, "errors": []}
            ],
        }

    monkeypatch.setattr(routes, "empty_trash", fake_no_left)
    code, out, err = run_cli(capsys, "empty")
    assert code == 0
    assert err == ""
    assert out.splitlines() == ["HOME\txdg\t0 deleted"]
    code, out, err = run_cli(capsys, "empty", "--source", "xdg")
    assert code == 0
    assert err == ""
    assert out.splitlines() == ["HOME\txdg\t0 deleted"]


def test_acc_cli_121_empty_reports_a_source_that_fails(cli_env, trash_dir, capsys):
    add_trash_item(trash_dir, "xdg.txt", str(cli_env["workspace"] / "xdg.txt"), "xdg")
    cache = make_trash(cli_env["homes"] / "cache")
    add_trash_item(cache, "cached.txt", "/home/cache/cached.txt", "abc")
    label = str(cache)

    cache.chmod(0o000)
    try:
        code, out, err = run_cli(capsys, "empty")
    finally:
        cache.chmod(0o755)

    assert code == 1
    assert all(line.startswith("jupyterlab-trash: ") for line in err.splitlines())
    assert label in err
    assert "cache" in err
    assert "Permission denied" in err
    rows = {row[1]: row for row in (line.split("\t") for line in out.splitlines() if line)}
    assert rows["xdg"][2] == "1 deleted"
    assert rows["cache"][2] == "0 deleted"
    assert list((trash_dir / "files").iterdir()) == []
    assert list((trash_dir / "info").iterdir()) == []
    assert (cache / "files" / "cached.txt").read_text() == "abc"
    assert (cache / "info" / "cached.txt.trashinfo").exists()

    cache.chmod(0o000)
    try:
        code, out, err = run_cli(capsys, "empty", "--source", "cache")
    finally:
        cache.chmod(0o755)

    assert code == 1
    assert all(line.startswith("jupyterlab-trash: ") for line in err.splitlines())
    assert label in err
    assert "cache" in err
    assert "Permission denied" in err
    assert (cache / "files" / "cached.txt").exists()
    assert (cache / "info" / "cached.txt.trashinfo").exists()


def test_acc_cli_122_volume_add_writes_settings_and_lists_source(
    cli_env, tmp_path, capsys
):
    mount = tmp_path / "mount"
    trash = dash_trash(mount)
    add_trash_item(trash, "added.txt", str(mount / "added.txt"), "abc")
    write_settings(
        cli_env["settings_dir"],
        json.dumps({"theme": "dark", "nested": {"keep": True}}),
    )

    code, out, err = run_cli(capsys, "volume", "add", str(mount))

    assert code == 0
    assert err == ""
    assert out == f"added {mount}\n"
    data = settings_data(cli_env["settings_dir"])
    assert data["volumes"] == [str(mount)]
    assert data["theme"] == "dark"
    assert data["nested"] == {"keep": True}

    code, out, err = run_cli(capsys, "volume", "list")
    assert code == 0
    assert err == ""
    rows = [line.split("\t") for line in out.splitlines() if line]
    assert [row for row in rows if row[1] == str(mount)] == [
        [str(mount), str(mount), "extension settings"]
    ]

    code, out, err = run_cli(capsys, "info")
    assert code == 0
    assert err == ""
    source_lines = [
        line.split("\t")
        for line in out.splitlines()
        if line.startswith("SOURCE\t")
    ]
    location_lines = [
        fields for fields in source_lines if fields[2] == f"location:{trash}"
    ]
    assert len(location_lines) == 1
    assert location_lines[0][1] == str(mount)
    assert location_lines[0][3] == "1"
    assert location_lines[0][4] == "3 B"
    assert location_lines[0][5] == os.path.realpath(trash)


def test_acc_cli_114_sticky_trash_volume_resolves_by_unique_label(
    cli_env, tmp_path, capsys
):
    mount = tmp_path / "mount"
    sticky = mount / ".Trash"
    sticky.mkdir(parents=True)
    sticky.chmod(0o1777)
    trash = make_trash(sticky / str(UID))
    original = mount / "a.txt"
    add_trash_item(trash, "a.txt", str(original), "abc")
    write_settings(cli_env["settings_dir"], json.dumps({"volumes": [str(mount)]}))

    code, out, err = run_cli(capsys, "info", "--source", str(mount))

    assert code == 0
    assert err == ""
    lines = [line.split("\t") for line in out.splitlines()]
    assert lines[0][:3] == ["SOURCE", str(mount), f"location:{trash}"]
    assert lines[0][4] == "3 B"
    assert [fields[1] for fields in lines if fields[0] == "ITEM"] == ["a.txt"]

    code, out, err = run_cli(capsys, "restore", "a.txt", "--source", str(mount))

    assert code == 0
    assert err == ""
    assert out == f"restored {original}\n"
    assert original.read_text() == "abc"
    assert not (trash / "files" / "a.txt").exists()


def test_acc_cli_114_shared_label_reports_several_sources(
    cli_env, tmp_path, capsys
):
    mount = tmp_path / "mount"
    dash = dash_trash(mount)
    sticky_root = mount / ".Trash"
    sticky_root.mkdir(parents=True)
    sticky_root.chmod(0o1777)
    sticky = make_trash(sticky_root / str(UID))
    write_settings(cli_env["settings_dir"], json.dumps({"volumes": [str(mount)]}))

    code, out, err = run_cli(capsys, "info", "--source", str(mount))

    assert code == 1
    assert out == ""
    assert err == (
        f"jupyterlab-trash: source '{mount}' matches several sources "
        f"(location:{dash}, location:{sticky}) - use a source id\n"
    )


async def test_acc_cli_123_volume_remove_removes_settings_and_source(
    cli_env, jp_fetch, tmp_path, capsys
):
    mount = tmp_path / "mount"
    trash = dash_trash(mount)
    add_trash_item(trash, "gone.txt", str(mount / "gone.txt"), "x")

    code, out, err = run_cli(capsys, "volume", "add", str(mount))
    assert code == 0
    assert err == ""
    sources = json.loads((await jp_fetch(NAMESPACE, "sources")).body)
    assert f"location:{trash}" in [source["id"] for source in sources]

    code, out, err = run_cli(capsys, "volume", "list")
    assert any(
        row[1] == str(mount)
        for row in (line.split("\t") for line in out.splitlines() if line)
    )

    code, out, err = run_cli(capsys, "volume", "remove", str(mount))

    assert code == 0
    assert err == ""
    assert out == f"removed {mount}\n"
    assert settings_data(cli_env["settings_dir"])["volumes"] == []
    code, out, err = run_cli(capsys, "volume", "list")
    assert all(
        row[1] != str(mount)
        for row in (line.split("\t") for line in out.splitlines() if line)
    )
    sources = json.loads((await jp_fetch(NAMESPACE, "sources")).body)
    assert f"location:{trash}" not in [source["id"] for source in sources]


def test_acc_cli_123_volume_remove_refuses_base_location(cli_env, tmp_path, capsys):
    base_dir = tmp_path / "base"
    base_trash = dash_trash(base_dir)
    add_trash_item(base_trash, "keep.txt", str(base_dir / "keep.txt"), "keep")
    write_config(
        cli_env["config_dir"],
        "jupyter_lab_config.py",
        f"c = get_config()\nc.TrashManagement.locations = [{str(base_dir)!r}]\n",
    )
    write_settings(cli_env["settings_dir"], json.dumps({"volumes": [str(base_dir)]}))
    settings_file = settings.settings_path(cli_env["settings_dir"])
    before = settings_file.read_text()

    code, out, err = run_cli(capsys, "volume", "remove", str(base_dir))

    assert code == 1
    assert out == ""
    assert "fixed by the JupyterLab base config" in err
    assert str(base_dir) in err
    assert settings_file.read_text() == before
    code, out, err = run_cli(capsys, "volume", "list")
    assert code == 0
    rows = [line.split("\t") for line in out.splitlines() if line]
    assert [row for row in rows if row[1] == str(base_dir)] == [
        [str(base_dir), str(base_dir), "base config"]
    ]
    code, out, err = run_cli(capsys, "info")
    assert code == 0
    ids = [
        line.split("\t")[2]
        for line in out.splitlines()
        if line.startswith("SOURCE\t")
    ]
    assert f"location:{base_trash}" in ids


def test_acc_cli_124_volume_list_dedups_shared_path(cli_env, tmp_path, capsys):
    shared = tmp_path / "shared"
    settings_only = tmp_path / "settings-only"
    write_config(
        cli_env["config_dir"],
        "jupyter_lab_config.py",
        f"c = get_config()\nc.TrashManagement.locations = [{str(shared)!r}]\n",
    )
    write_settings(
        cli_env["settings_dir"],
        json.dumps({"volumes": [str(shared), str(settings_only)]}),
    )

    code, out, err = run_cli(capsys, "volume", "list")

    assert code == 0
    assert err == ""
    rows = [line.split("\t") for line in out.splitlines() if line]
    assert [row for row in rows if row[1] == str(shared)] == [
        [str(shared), str(shared), "base config"]
    ]
    assert [row for row in rows if row[1] == str(settings_only)] == [
        [str(settings_only), str(settings_only), "extension settings"]
    ]


def test_acc_cli_124_merge_locations_dedups_equivalent_paths(tmp_path):
    shared = tmp_path / "shared"
    other = tmp_path / "other"
    base = [str(shared), str(other)]
    extra = [
        f"{other}/",
        f"{shared}/.",
        f"{shared}/../{shared.name}",
        str(shared),
    ]
    assert settings.merge_locations(base, extra) == [str(shared), str(other)]


def test_acc_cli_125_volume_list_names_label_and_origin(
    cli_env, tmp_path, monkeypatch, capsys
):
    home = cli_env["home"]
    data_home = home / ".local" / "share"
    monkeypatch.setenv("XDG_DATA_HOME", str(data_home))
    make_trash(data_home / "Trash")
    homes = cli_env["homes"]
    alice_trash = make_trash(homes / "alice" / ".local" / "share" / "Trash")
    base_folder = tmp_path / "base-folder"
    settings_folder = tmp_path / "settings-folder"
    write_config(
        cli_env["config_dir"],
        "jupyter_lab_config.py",
        f"c = get_config()\nc.TrashManagement.locations = [{str(base_folder)!r}]\n",
    )
    write_settings(
        cli_env["settings_dir"],
        json.dumps({"volumes": [str(settings_folder)]}),
    )

    code, out, err = run_cli(capsys, "volume", "list")

    assert code == 0
    assert err == ""
    rows = [line.split("\t") for line in out.splitlines() if line]
    assert rows
    assert all(len(row) == 3 and all(row) for row in rows)
    by_location = {}
    for label, location, origin in rows:
        by_location.setdefault(location, []).append((label, origin))
    assert by_location[str(cli_env["workspace"])] == [("WORKSPACE", "base config")]
    assert by_location[str(base_folder)] == [(str(base_folder), "base config")]
    assert by_location[str(settings_folder)] == [
        (str(settings_folder), "extension settings")
    ]
    assert by_location[str(data_home / "Trash")] == [("HOME", "base config")]
    assert by_location[str(alice_trash)] == [(str(homes / "alice"), "base config")]


def test_acc_cli_126_schema_declares_volumes_list():
    schema = json.loads((ROOT / "schema" / "plugin.json").read_text())
    assert schema["type"] == "object"
    volumes = schema["properties"]["volumes"]
    assert volumes["type"] == "array"
    assert volumes["items"]["type"] == "string"
    assert volumes["default"] == []
    assert schema["additionalProperties"] is False
    package = json.loads((ROOT / "package.json").read_text())
    assert package["jupyterlab"]["schemaDir"] == "schema"
    assert "schema/*.json" in package["files"]


def test_acc_cli_126_built_labextension_carries_schema():
    built = (
        ROOT
        / "jupyterlab_trash_mgmt_extension"
        / "labextension"
        / "schemas"
        / "@stellarshenson"
        / "jupyterlab-trash-mgmt-extension"
        / "plugin.json"
    )
    if not built.exists():
        pytest.skip("labextension is not built in this checkout")
    schema = json.loads(built.read_text())
    assert schema["properties"]["volumes"]["type"] == "array"


def test_acc_cli_127_restore_onto_existing_path_changes_nothing(
    cli_env, trash_dir, tmp_path, capsys
):
    original = tmp_path / "original" / "file.txt"
    original.parent.mkdir(parents=True)
    original.write_text("already here")
    add_trash_item(trash_dir, "file.txt", str(original), "trash copy")
    before = snapshot_tree(trash_dir)

    code, out, err = run_cli(capsys, "restore", "file.txt")

    assert code == 1
    assert out == ""
    assert err.startswith("jupyterlab-trash: ")
    assert "Destination already exists" in err
    assert original.read_text() == "already here"
    assert snapshot_tree(trash_dir) == before


def test_acc_cli_127_restore_into_read_only_parent_changes_nothing(
    cli_env, trash_dir, tmp_path, capsys
):
    locked = tmp_path / "locked"
    locked.mkdir()
    original = locked / "sub" / "file.txt"
    add_trash_item(trash_dir, "file.txt", str(original), "keep")
    before = snapshot_tree(trash_dir)
    locked.chmod(0o555)
    try:
        code, out, err = run_cli(capsys, "restore", "file.txt")
    finally:
        locked.chmod(0o755)

    assert code == 1
    assert out == ""
    assert err.startswith("jupyterlab-trash: ")
    assert len(err.strip().splitlines()) == 1
    assert snapshot_tree(trash_dir) == before


def test_acc_cli_127_restore_onto_parent_file_changes_nothing(
    cli_env, trash_dir, tmp_path, capsys
):
    blocker = tmp_path / "blocker"
    blocker.write_text("not a directory")
    original = blocker / "file.txt"
    add_trash_item(trash_dir, "file.txt", str(original), "keep")
    before = snapshot_tree(trash_dir)

    code, out, err = run_cli(capsys, "restore", "file.txt")

    assert code == 1
    assert out == ""
    assert err.startswith("jupyterlab-trash: ")
    assert len(err.strip().splitlines()) == 1
    assert snapshot_tree(trash_dir) == before


def test_acc_cli_127_delete_unknown_item_changes_nothing(
    cli_env, trash_dir, capsys
):
    add_trash_item(trash_dir, "kept.txt", str(cli_env["workspace"] / "kept.txt"), "keep")
    before = snapshot_tree(trash_dir)

    code, out, err = run_cli(capsys, "delete", "missing.txt")

    assert code == 1
    assert out == ""
    assert err.startswith("jupyterlab-trash: ")
    assert "Item not found in trash" in err
    assert snapshot_tree(trash_dir) == before


@pytest.mark.parametrize("trash_path", ["../escape", "/abs/path", "."])
def test_acc_cli_127_item_outside_trash_changes_nothing(
    cli_env, trash_dir, capsys, trash_path
):
    add_trash_item(trash_dir, "kept.txt", str(cli_env["workspace"] / "kept.txt"), "keep")
    before = snapshot_tree(trash_dir)

    for command in ("restore", "delete"):
        code, out, err = run_cli(capsys, command, trash_path)
        assert code == 1
        assert out == ""
        assert err.startswith("jupyterlab-trash: ")
        assert "Invalid trash path" in err
        assert snapshot_tree(trash_dir) == before


def test_acc_cli_127_unknown_source_changes_nothing(cli_env, trash_dir, capsys):
    add_trash_item(trash_dir, "file.txt", str(cli_env["workspace"] / "file.txt"), "keep")
    before = snapshot_tree(trash_dir)

    code, out, err = run_cli(capsys, "restore", "file.txt", "--source", "nope")

    assert code == 1
    assert out == ""
    assert err.startswith("jupyterlab-trash: ")
    assert "unknown source 'nope'" in err
    assert "jupyterlab-trash info" in err
    assert snapshot_tree(trash_dir) == before


def test_acc_cli_128_skill_is_named_short_and_points_at_help():
    skill = ROOT / ".agents" / "skills" / "jupyterlab-trash-mgmt-extension" / "SKILL.md"
    text = skill.read_text()
    lines = text.splitlines()
    assert text.startswith("---\n")
    frontmatter = text.split("---", 2)[1]
    assert any(
        line.strip() == "name: jupyterlab-trash-mgmt-extension"
        for line in frontmatter.splitlines()
    )
    assert len(lines) < 30
    assert "`jupyterlab-trash --help`" in text
    assert "`jupyterlab-trash <command> --help`" in text
    headings = [line.strip() for line in lines if line.startswith("## ")]
    assert headings == ["## Rules"]


def test_acc_cli_129_skill_in_wheel_and_readme():
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text())
    targets = pyproject["tool"]["hatch"]["build"]["targets"]
    shared = targets["wheel"]["shared-data"]
    assert shared[".agents/skills/jupyterlab-trash-mgmt-extension"] == (
        "share/jupyter/agents/skills/jupyterlab-trash-mgmt-extension"
    )
    assert ".agents" not in targets["sdist"]["exclude"]
    readme = (ROOT / "README.md").read_text()
    assert ".agents/skills/jupyterlab-trash-mgmt-extension" in readme
    assert "share/jupyter/agents/skills/jupyterlab-trash-mgmt-extension" in readme
