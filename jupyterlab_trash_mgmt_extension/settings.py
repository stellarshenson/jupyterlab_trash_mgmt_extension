"""Extension settings helpers shared by the server extension and the CLI."""

import json
import os
import tempfile
from pathlib import Path

import json5
from jupyter_core.paths import jupyter_config_dir

PACKAGE = "@stellarshenson/jupyterlab-trash-mgmt-extension"
PLUGIN = "plugin"
SETTINGS_FILE = "plugin.jupyterlab-settings"


def _candidate_apps(server_app):
    """Application objects that can carry a LabApp user_settings_dir trait."""
    yield server_app
    starter = getattr(server_app, 'starter_app', None)
    if starter is not None:
        yield starter
    manager = getattr(server_app, 'extension_manager', None)
    points = getattr(manager, 'extension_points', None)
    if points is not None:
        lab = points.get('lab') if hasattr(points, 'get') else None
        app = getattr(lab, 'app', None)
        if app is not None:
            yield app
    extension_apps = getattr(server_app, 'extension_apps', None)
    if extension_apps:
        apps = extension_apps.values() if isinstance(extension_apps, dict) else extension_apps
        yield from apps


def user_settings_dir(server_app=None, config=None) -> Path:
    """The JupyterLab user-settings directory: app trait, loaded config, env, default."""
    if server_app is not None:
        for app in _candidate_apps(server_app):
            value = getattr(app, 'user_settings_dir', None)
            if value:
                return Path(os.path.abspath(os.path.expanduser(str(value))))
    if config is not None:
        lab = config.get('LabApp', {}) or {}
        value = lab.get('user_settings_dir')
        if value:
            return Path(os.path.abspath(os.path.expanduser(str(value))))
    value = os.environ.get('JUPYTERLAB_SETTINGS_DIR')
    if value:
        return Path(os.path.abspath(value))
    return Path(os.path.abspath(os.path.join(jupyter_config_dir(), 'lab', 'user-settings')))


def settings_path(settings_dir) -> Path:
    """The extension plugin settings file inside a user-settings directory."""
    return Path(settings_dir) / PACKAGE / SETTINGS_FILE


def read_settings(path) -> dict:
    """Read a settings file strictly as a JSON5 object; a missing file is an empty mapping."""
    path = Path(path)
    try:
        text = path.read_text(encoding='utf-8')
    except FileNotFoundError:
        return {}
    try:
        data = json5.loads(text)
    except ValueError as error:
        raise ValueError(f'invalid JSON5: {error}') from error
    if not isinstance(data, dict):
        raise ValueError('settings file is not a JSON object')
    return data


def read_volumes(settings_dir) -> list[str]:
    """The volumes setting, tolerant of a missing or malformed file; non-strings are dropped."""
    try:
        data = read_settings(settings_path(settings_dir))
    except Exception:
        return []
    volumes = data.get('volumes', [])
    if not isinstance(volumes, list):
        return []
    return [item for item in volumes if isinstance(item, str)]


def write_volumes(settings_dir, volumes) -> Path:
    """Update the volumes key, preserving other keys, and replace the settings file atomically."""
    path = settings_path(settings_dir)
    data = read_settings(path)
    current = data.get('volumes', [])
    if not isinstance(current, list) or not all(isinstance(item, str) for item in current):
        raise ValueError("'volumes' must be a list of strings")
    data['volumes'] = list(volumes)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f'.{path.name}.', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            handle.write(json.dumps(data, indent=4) + '\n')
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise
    return path


def resolve_volumes(settings_dir, root_dir) -> list[str]:
    """The volumes setting resolved against the notebook root."""
    from .routes import resolve_locations

    return resolve_locations(read_volumes(settings_dir), root_dir)


def merge_locations(base, extra) -> list[str]:
    """Normalized absolute locations, base first then extra, first occurrence wins."""
    merged = []
    seen = set()
    for location in [*base, *extra]:
        normalized = os.path.abspath(os.path.expanduser(os.fspath(location)))
        if normalized not in seen:
            seen.add(normalized)
            merged.append(normalized)
    return merged
