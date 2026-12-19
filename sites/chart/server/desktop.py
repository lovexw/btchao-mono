# Item 53: "Get the desktop app" -> Create desktop shortcut.
#
#   GET    /api/desktop-shortcut   where the shortcuts would go, whether a file is there and whether
#                                  ChartDesk made it ({path, exists, ours} for each place)
#   POST   /api/desktop-shortcut   body {"startMenu": bool}: create (or refresh) the shortcut on the
#                                  Desktop, and in the Start menu (Windows) / applications menu
#                                  (Linux) when asked; answers what was created, read back from disk.
#                                  A file of the same name that ChartDesk did not make is never
#                                  replaced: on the Desktop that is a 409 (nothing written); in the
#                                  optional menu spot it is left alone and listed under `skipped`,
#                                  and the Desktop shortcut is still created
#   DELETE /api/desktop-shortcut   remove the ChartDesk shortcuts (only ones ChartDesk made)
# On macOS (final audit, part MAC) the places are `applications` (ChartDesk.app, the one that must
# be made: a foreign app there is the 409) and `desktop` (the link to it: a foreign file there is
# skipped); GET adds `legacy` (an earlier version's ChartDesk.command on the Desktop, or null), POST
# adds `retired` (that .command, removed because it carries MARK). Every GET answer carries
# `python` (python_info: the page's macOS line about installing Python 3 from python.org).
#
# The handler applies state_change_allowed() (X-ChartDesk: 1, same origin) to every request here,
# reads included. The shortcut's content is decided by the server alone (its own folder, port and
# data folder); the client sends no path. The only exception is the query parameter `target_dir`,
# which is honoured ONLY by a server started with --allow-test-dirs (tests). Such a server then
# insists on it for every request, so a test instance can never touch the real Desktop or Start
# menu; any other server refuses target_dir outright.
#
# What the shortcut runs (the hidden launcher from item 11, which starts the server when it is not
# running and then opens the app in its own window, see launch/launch.py open_app()):
#   Windows  ChartDesk.lnk -> %SystemRoot%\System32\wscript.exe "<root>\launch\ChartDesk.vbs"
#            [--port N] [--userdata DIR], icon <root>\icons\chartdesk.ico, written and read back
#            through the shell's IShellLinkW + IPersistFile interfaces (declared with Add-Type) in
#            one PowerShell run (values passed in environment variables, never pasted into the
#            script). NOT through WScript.Shell's CreateShortcut: it converts every string to the
#            ANSI code page and loses non-ANSI letters in paths; see the comment above PS_SCRIPT.
#   macOS    (final audit, part MAC) a real app, ~/Applications/ChartDesk.app (the user's own
#            Applications folder: no admin rights; made when missing), plus a Desktop entry for it:
#              Contents/Info.plist          CFBundleName / DisplayName ChartDesk, CFBundleIdentifier
#                                           local.chartdesk.app, CFBundleExecutable ChartDesk,
#                                           CFBundleIconFile chartdesk.icns, APPL, LSMinimumSystemVersion,
#                                           NSHighResolutionCapable, and APP_MARK_KEY = MARK
#              Contents/MacOS/ChartDesk     a /bin/sh script (mode 755, MARK in a comment) that runs
#                                           launch/launch.py --gui with the Python that runs this
#                                           server, with this server's --port / --userdata; output to
#                                           ~/Library/Logs/ChartDesk/launch.log, never a Terminal window
#              Contents/Resources/chartdesk.icns   icons/chartdesk.icns (tools/make_icons.py)
#            The Desktop entry is a SYMBOLIC LINK ~/Desktop/ChartDesk.app -> the app (not a Finder
#            alias: an alias is a bookmark only macOS APIs or Finder scripting can write, which needs
#            a non-stdlib module or an Automation permission prompt; a symlink is one os.symlink, and
#            its target never moves, so an alias's move-tracking buys nothing). Finder shows it with
#            the app's icon and an arrow. The ChartDesk.command an earlier version put on the Desktop
#            is removed when it carries MARK. The app is built beside the old one and swapped in.
#   Linux    ChartDesk.desktop on the Desktop (XDG desktop folder) and, when asked,
#            ~/.local/share/applications/chartdesk.desktop (the applications menu).
# Only files that carry ChartDesk's mark are replaced or removed (see is_ours / is_our_app / MARK):
# an app, a link or a file of the same name that ChartDesk did not make is never touched.
import base64
import json
import ntpath
import os
import plistlib
import posixpath
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.parse

from . import VERSION
from .api import BadRequest
from .probe import app_url

NAME = "ChartDesk"
DESCRIPTION = "ChartDesk: opens the app in its own window and starts its local server when needed"
MARK = "X-ChartDesk-Shortcut=1"          # in every .desktop file and Mac app ChartDesk writes
DEFAULT_PORT = 8086
# macOS (final audit, part MAC)
APP_NAME = "ChartDesk.app"
APP_ID = "local.chartdesk.app"
APP_MARK_KEY = "ChartDeskMark"            # Info.plist key whose value is MARK
APP_EXECUTABLE = NAME                     # Contents/MacOS/ChartDesk
APP_ICON = "chartdesk.icns"
APP_MIN_MACOS = "10.13"
APP_LOG = "~/Library/Logs/ChartDesk/launch.log"
LEGACY_COMMAND = "ChartDesk.command"      # what item 53 put on a Mac's Desktop before part MAC
MIN_PYTHON = (3, 9)                       # launch/launch.py's MIN_PYTHON (tests keep them equal)
PYTHON_MAC_URL = "https://www.python.org/downloads/macos/"
# where Apple's own Python 3 lives: /usr/bin/python3 is the shim of Xcode's command line tools,
# which runs the tools' (or Xcode's) Python 3.9
APPLE_PYTHON_PREFIXES = ("/usr/bin/", "/System/", "/Library/Developer/CommandLineTools/",
                         "/Applications/Xcode")
MAX_BODY = 4096
PATH = "/api/desktop-shortcut"
CREATE_NO_WINDOW = 0x08000000
JSON_HEADERS = {"Cache-Control": "no-store"}
PS_TIMEOUT = 60


class ShortcutError(Exception):
    def __init__(self, status, error, detail, **extra):
        super().__init__(detail)
        self.status, self.error, self.detail, self.extra = status, error, detail, extra

    def body(self):
        return json.dumps({"error": self.error, "detail": self.detail, **self.extra}).encode("utf-8")


def is_desktop_path(path):
    return path == PATH or path.startswith(PATH + "/")


def platform_kind(sys_platform=None):
    p = sys_platform or sys.platform
    if p.startswith("win"):
        return "windows"
    if p == "darwin":
        return "macos"
    if p.startswith(("linux", "freebsd", "openbsd", "netbsd")):
        return "linux"
    return "other"


# ---- what the shortcut runs (pure) ---------------------------------------------------------------
def same_path(a, b):
    return bool(a and b) and os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def launcher_options(port, userdata=None, default_userdata=None, default_port=DEFAULT_PORT):
    """The launcher options that make a cold start bring back THIS server: its port when not the
    default, its data folder when not the default one."""
    opts = []
    if port and port != default_port:
        opts += ["--port", str(port)]
    if userdata and not same_path(userdata, default_userdata):
        opts += ["--userdata", os.path.abspath(userdata)]
    return opts


def wsh_quote(arg):
    """One argument on a wscript.exe command line. Windows Script Host splits on spaces and drops
    the double quotes around an argument; it has no escapes (and a Windows path cannot hold ")."""
    arg = str(arg)
    if '"' in arg or "\n" in arg or "\r" in arg:
        raise ValueError(f"cannot put {arg!r} on a shortcut's command line")
    return f'"{arg}"' if (not arg or " " in arg or "\t" in arg) else arg


def windows_spec(root, opts, system_root=None):
    """What ChartDesk.lnk holds: TargetPath, Arguments, WorkingDirectory, IconLocation, Description."""
    sysroot = system_root or os.environ.get("SystemRoot") or os.environ.get("WINDIR") or r"C:\Windows"
    vbs = ntpath.join(root, "launch", "ChartDesk.vbs")
    ico = ntpath.join(root, "icons", "chartdesk.ico")
    return {"target": ntpath.join(sysroot, "System32", "wscript.exe"),
            "arguments": " ".join(wsh_quote(a) for a in [vbs, *opts]),
            "workingDirectory": root,
            "icon": ico + ",0", "iconPath": ico, "iconIndex": 0,
            "description": DESCRIPTION}


def app_info_plist(root, version=VERSION):
    """macOS ChartDesk.app's Contents/Info.plist (XML; plistlib reads it back)."""
    return plistlib.dumps({
        "CFBundleDevelopmentRegion": "en",
        "CFBundleDisplayName": NAME,
        "CFBundleExecutable": APP_EXECUTABLE,
        "CFBundleIconFile": APP_ICON,
        "CFBundleIdentifier": APP_ID,
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleName": NAME,
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": version,
        "CFBundleVersion": version,
        "LSApplicationCategoryType": "public.app-category.finance",
        "LSMinimumSystemVersion": APP_MIN_MACOS,
        "NSHighResolutionCapable": True,
        APP_MARK_KEY: MARK,
        "ChartDeskFolder": root,                # which ChartDesk folder this app starts
    }, fmt=plistlib.FMT_XML, sort_keys=True)


def app_script_text(python, root, opts, port=DEFAULT_PORT):
    """macOS ChartDesk.app's Contents/MacOS/ChartDesk: a /bin/sh script (POSIX paths) that runs
    launch/launch.py --gui with `python` and the server's options, its output appended to
    ~/Library/Logs/ChartDesk/launch.log (kept under about 1 MB: the previous one is launch.log.1),
    so no Terminal window opens. A moved ChartDesk folder or a removed Python is said in a dialog
    (osascript, the text passed as an argument, never pasted into the AppleScript)."""
    q = shlex.quote
    url = app_url(port)
    args = " ".join(q(a) for a in ["--gui", *opts])
    return f"""#!/bin/sh
# {NAME}.app, made by ChartDesk's "Get the desktop app" ({MARK}).
# Starts the ChartDesk server when it is not running, then opens the app in its own window
# (launch/launch.py). Output: {APP_LOG} (no Terminal window).
ROOT={q(root)}
PYTHON={q(python)}
LOG_DIR="$HOME/Library/Logs/ChartDesk"
LOG="$LOG_DIR/launch.log"
mkdir -p "$LOG_DIR" 2>/dev/null
if [ -f "$LOG" ] && [ "$(( $(wc -c < "$LOG") ))" -gt 1000000 ]; then mv -f "$LOG" "$LOG.1"; fi
echo "=== $(date '+%Y-%m-%d %H:%M:%S') $0" >> "$LOG" 2>/dev/null
fail() {{
  echo "$1" >> "$LOG" 2>/dev/null
  /usr/bin/osascript -e 'on run argv' -e 'display alert "ChartDesk" message (item 1 of argv) as critical' -e 'end run' "$1" >/dev/null 2>&1
  exit 1
}}
[ -f "$ROOT/launch/launch.py" ] || fail "The ChartDesk folder is no longer at $ROOT. Start ChartDesk from its folder (python3 start-server.py in Terminal), open {url} and press Get the desktop app again."
[ -x "$PYTHON" ] || fail "The Python that ChartDesk was set up with is gone ($PYTHON). Install Python 3 from python.org, start ChartDesk with it (python3 start-server.py in Terminal), open {url} and press Get the desktop app again."
cd "$ROOT" || fail "ChartDesk cannot open its folder $ROOT."
exec "$PYTHON" "$ROOT/launch/launch.py" {args} >> "$LOG" 2>&1
"""


def python_info(kind, executable=None, version=None, base_prefix=None, realpath=os.path.realpath):
    """The Python that runs this server, for the page's Mac prerequisite line: {executable,
    version, apple (macOS only: Apple's Python of Xcode's command line tools, through the
    /usr/bin/python3 shim or a venv made from it), tooOld (older than MIN_PYTHON, launch.py's
    floor), minimum}."""
    exe = executable or sys.executable or ""
    v = tuple((version or sys.version_info)[:3])
    places = [exe, base_prefix if base_prefix is not None else sys.base_prefix]
    try:
        places.append(realpath(exe))
    except (OSError, ValueError):
        pass
    apple = kind == "macos" and any(str(p).startswith(APPLE_PYTHON_PREFIXES) for p in places if p)
    return {"executable": exe, "version": ".".join(str(x) for x in v), "apple": apple,
            "tooOld": v[:2] < MIN_PYTHON, "minimum": ".".join(str(x) for x in MIN_PYTHON)}


_EXEC_RESERVED = set(" \t\n\"'\\><~|&;$*?#()`")


def desktop_exec_arg(arg):
    """One argument of a .desktop Exec= line (Desktop Entry Specification, "The Exec key"):
    quoted when it holds a reserved character, with ", `, $ and \\ escaped inside the quotes;
    % doubled (field codes). The caller escapes the whole value as a string afterwards."""
    arg = str(arg)
    if "\n" in arg or "\r" in arg:
        raise ValueError(f"cannot put {arg!r} on an Exec line")
    arg = arg.replace("%", "%%")
    if arg and not any(c in _EXEC_RESERVED for c in arg):
        return arg
    out = "".join("\\" + c if c in '"`$\\' else c for c in arg)
    return f'"{out}"'


def desktop_string(value):
    """A .desktop string value: \\ -> \\\\ (and no line breaks)."""
    value = str(value)
    if "\n" in value or "\r" in value:
        raise ValueError(f"cannot put {value!r} in a .desktop file")
    return value.replace("\\", "\\\\")


def desktop_entry_text(python, root, opts):
    """Linux ChartDesk.desktop (Desktop Entry Specification 1.5; POSIX paths)."""
    launcher = posixpath.join(root, "launch", "launch.py")
    exec_line = " ".join(desktop_exec_arg(a) for a in [python, launcher, *opts])
    icon = posixpath.join(root, "icons", "chartdesk-512.png")
    return ("[Desktop Entry]\n"
            "Type=Application\n"
            "Version=1.5\n"
            f"Name={NAME}\n"
            "Comment=Stock and crypto charts in their own window; starts the local ChartDesk server when needed\n"
            f"Exec={desktop_string(exec_line)}\n"
            f"Path={desktop_string(root)}\n"
            f"Icon={desktop_string(icon)}\n"
            "Terminal=false\n"
            "Categories=Office;Finance;\n"
            "StartupNotify=false\n"
            f"{MARK}\n")


def xdg_desktop_dir(home, user_dirs_text=None):
    """$XDG_DESKTOP_DIR from ~/.config/user-dirs.dirs (XDG_DESKTOP_DIR="$HOME/Desktop"), else ~/Desktop."""
    for line in (user_dirs_text or "").splitlines():
        line = line.strip()
        if line.startswith("XDG_DESKTOP_DIR="):
            v = line.split("=", 1)[1].strip().strip('"')
            v = v.replace("$HOME", home)
            if v.startswith("/"):
                return v
    return posixpath.join(home, "Desktop")


def is_ours(kind, info):
    """A shortcut ChartDesk may replace or remove: a .lnk whose description or command names
    ChartDesk's launcher (any ChartDesk folder: an older copy's shortcut is replaced too), or a
    .command / .desktop file that carries MARK."""
    if not info or not info.get("exists"):
        return False
    if kind == "windows":
        cmd = f"{info.get('target') or ''} {info.get('arguments') or ''}".lower()
        return (info.get("description") == DESCRIPTION or "chartdesk.vbs" in cmd
                or ("launch.py" in cmd and "chartdesk" in cmd))
    return MARK in (info.get("text") or "")


def foreign_detail(path):
    """The 409 sentence for a file of the shortcut's name on the Desktop that ChartDesk did not make
    (it may be another program's shortcut, e.g. one a browser made when it installed ChartDesk as
    an app). ChartDesk never replaces or removes it; renaming it keeps it working."""
    return (f"{path} already exists and was not made by ChartDesk (it may be another program's "
            "shortcut), so ChartDesk leaves it alone. To add ChartDesk's own shortcut there, rename "
            "that file, then try again.")


def foreign_reason(path):
    """Why the optional menu shortcut was skipped (POST `skipped[].reason`)."""
    return f"a {os.path.basename(path)} that ChartDesk did not make is already there, and ChartDesk leaves it alone"


# ---- macOS: the app bundle and its Desktop entry (final audit, part MAC) ---------------------------
def read_app(path):
    """What is at a ChartDesk.app path: {exists, isLink, plist (dict or None), script (text of
    Contents/MacOS/ChartDesk, at most 20 kB, or None)}. Never follows a symbolic link."""
    if not path or not os.path.lexists(path):
        return {"exists": False}
    info = {"exists": True, "isLink": os.path.islink(path), "plist": None, "script": None}
    if info["isLink"] or not os.path.isdir(path):
        return info
    try:
        with open(os.path.join(path, "Contents", "Info.plist"), "rb") as f:
            pl = plistlib.loads(f.read(1_000_000))
        info["plist"] = pl if isinstance(pl, dict) else None
    except Exception:  # noqa: BLE001 - another program's file: unreadable means "not ours"
        pass
    try:
        with open(os.path.join(path, "Contents", "MacOS", APP_EXECUTABLE), "rb") as f:
            info["script"] = f.read(20000).decode("utf-8", "replace")
    except OSError:
        pass
    return info


def is_our_app(info):
    """A ChartDesk.app that ChartDesk made: a real folder (never a link) whose Info.plist carries
    APP_MARK_KEY = MARK, or whose launcher script carries MARK (a damaged plist of our own app)."""
    if not info or not info.get("exists") or info.get("isLink"):
        return False
    pl = info.get("plist") or {}
    return pl.get(APP_MARK_KEY) == MARK or MARK in (info.get("script") or "")


def app_foreign_detail(path):
    """The 409 sentence for a ChartDesk.app in Applications that ChartDesk did not make."""
    return (f"{path} is already there and was not made by ChartDesk (it may be a web app that Safari "
            "or another browser added, or another program), so ChartDesk leaves it alone. To add "
            "ChartDesk's own app, rename or move that one, then try again.")


def mac_paths(folders):
    """{applications: <Applications>/ChartDesk.app, desktop: <Desktop>/ChartDesk.app (the link),
    legacy: <Desktop>/ChartDesk.command (an earlier version's)}; None where a folder is unknown."""
    apps, desk = folders.get("applications"), folders.get("desktop")
    return {"applications": os.path.join(apps, APP_NAME) if apps else None,
            "desktop": os.path.join(desk, APP_NAME) if desk else None,
            "legacy": os.path.join(desk, LEGACY_COMMAND) if desk else None}


class Links:
    """The macOS Desktop entry: a symbolic link to the app. (Tests on a Windows machine, where
    making a symbolic link needs a privilege, pass a stand-in with the same four methods.)"""

    @staticmethod
    def exists(path):
        return os.path.lexists(path)

    @staticmethod
    def read(path):
        """The link's target, or None when `path` is not a symbolic link."""
        try:
            return os.readlink(path) if os.path.islink(path) else None
        except OSError:
            return None

    @staticmethod
    def make(target, path):
        """Point `path` at `target` (a new link, swapped in over ChartDesk's old one)."""
        tmp = os.path.join(os.path.dirname(path), f".chartdesk-{os.getpid()}-{threading.get_ident()}.link")
        if os.path.lexists(tmp):
            os.remove(tmp)
        os.symlink(target, tmp)
        try:
            os.replace(tmp, path)
        except OSError:
            os.remove(tmp)
            raise

    @staticmethod
    def remove(path):
        os.remove(path)


def write_app_bundle(dest, python, root, opts, port, icns_path, chmod=os.chmod):
    """Build ChartDesk.app in a new folder beside `dest`, then swap it in (the old one, which the
    caller checked is ChartDesk's, is deleted after). Returns the script's path."""
    parent = os.path.dirname(dest)
    tmp = tempfile.mkdtemp(prefix=".chartdesk-", dir=parent)
    try:
        app = os.path.join(tmp, APP_NAME)
        contents = os.path.join(app, "Contents")
        os.makedirs(os.path.join(contents, "MacOS"))
        os.makedirs(os.path.join(contents, "Resources"))
        with open(os.path.join(contents, "Info.plist"), "wb") as f:
            f.write(app_info_plist(root))
        script = os.path.join(contents, "MacOS", APP_EXECUTABLE)
        with open(script, "w", encoding="utf-8", newline="\n") as f:
            f.write(app_script_text(python, root, opts, port))
        chmod(script, 0o755)                    # macOS runs only an executable bundle executable
        if icns_path and os.path.isfile(icns_path):
            with open(icns_path, "rb") as f:    # bytes only: no extended attribute (quarantine) copied
                icns = f.read()
            with open(os.path.join(contents, "Resources", APP_ICON), "wb") as f:
                f.write(icns)
        old = None
        if os.path.lexists(dest):
            old = os.path.join(tmp, "old-" + APP_NAME)
            os.rename(dest, old)
        try:
            os.rename(app, dest)
        except OSError:
            if old:
                os.rename(old, dest)
            raise
        return os.path.join(dest, "Contents", "MacOS", APP_EXECUTABLE)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ---- where shortcuts go ----------------------------------------------------------------------------
def _win_known_folder(guid):
    """SHGetKnownFolderPath (follows OneDrive / redirected Desktop folders); None when it fails."""
    try:
        import ctypes
        import uuid
        from ctypes import wintypes

        class GUID(ctypes.Structure):
            _fields_ = [("Data1", wintypes.DWORD), ("Data2", wintypes.WORD), ("Data3", wintypes.WORD),
                        ("Data4", ctypes.c_ubyte * 8)]
        u = uuid.UUID(guid)
        g = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))
        ptr = ctypes.c_void_p()
        shell32, ole32 = ctypes.windll.shell32, ctypes.windll.ole32
        shell32.SHGetKnownFolderPath.argtypes = [ctypes.POINTER(GUID), wintypes.DWORD, wintypes.HANDLE,
                                                 ctypes.POINTER(ctypes.c_void_p)]
        ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        hr = shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(ptr))
        try:
            return ctypes.wstring_at(ptr.value) if hr == 0 and ptr.value else None
        finally:
            if ptr.value:
                ole32.CoTaskMemFree(ptr)
    except (OSError, AttributeError, ImportError, ValueError):
        return None


FOLDERID_DESKTOP = "B4BFCC3A-DB2C-424C-B029-7FE99A87C641"
FOLDERID_PROGRAMS = "A77F5D77-2E2B-44C3-A6A2-ABA601054A51"     # the user's Start Menu\Programs


def real_folders(kind, env=None, home=None):
    """{"desktop": dir, "startMenu": dir or None} for the person running the server."""
    env = os.environ if env is None else env
    home = home or os.path.expanduser("~")
    if kind == "windows":
        desk = _win_known_folder(FOLDERID_DESKTOP) or os.path.join(env.get("USERPROFILE") or home, "Desktop")
        progs = _win_known_folder(FOLDERID_PROGRAMS) or os.path.join(
            env.get("APPDATA") or os.path.join(home, "AppData", "Roaming"),
            "Microsoft", "Windows", "Start Menu", "Programs")
        return {"desktop": desk, "startMenu": progs}
    if kind == "macos":
        return {"desktop": os.path.join(home, "Desktop"), "startMenu": None,
                "applications": os.path.join(home, "Applications")}
    if kind == "linux":
        cfg = env.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
        try:
            with open(os.path.join(cfg, "user-dirs.dirs"), encoding="utf-8") as f:
                text = f.read()
        except OSError:
            text = None
        data = env.get("XDG_DATA_HOME") or os.path.join(home, ".local", "share")
        return {"desktop": xdg_desktop_dir(home, text), "startMenu": os.path.join(data, "applications")}
    return {"desktop": None, "startMenu": None}


def test_folders(kind, target_dir):
    """--allow-test-dirs: the Desktop is target_dir itself, the menu its start-menu/ subfolder,
    macOS's Applications folder its Applications/ subfolder."""
    if kind == "macos":
        return {"desktop": target_dir, "startMenu": None,
                "applications": os.path.join(target_dir, "Applications")}
    return {"desktop": target_dir, "startMenu": os.path.join(target_dir, "start-menu")}


FILE_NAMES = {"windows": ("ChartDesk.lnk", "ChartDesk.lnk"),
              "macos": (APP_NAME, None),          # the Desktop entry; the app itself: mac_paths()
              "linux": ("ChartDesk.desktop", "chartdesk.desktop")}
MENU_LABEL = {"windows": "Start menu", "linux": "applications menu"}


def shortcut_paths(kind, folders):
    names = FILE_NAMES.get(kind)
    if not names or not folders.get("desktop"):
        return {"desktop": None, "startMenu": None}
    desk, menu = names
    return {"desktop": os.path.join(folders["desktop"], desk),
            "startMenu": os.path.join(folders["startMenu"], menu) if (menu and folders.get("startMenu")) else None}


# ---- Windows: the shell's link object through PowerShell ---------------------------------------------
# Every value comes from environment variables (CD_OP, CD_JOBS as JSON), never from the script text.
# The answer is ASCII-only JSON (non-ASCII characters escaped), so the console code page cannot
# mangle a non-ASCII path.
# The .lnk is written and read through IShellLinkW + IPersistFile (the Unicode interfaces behind
# WScript.Shell's CreateShortcut), declared with Add-Type. WScript.Shell itself converts every
# string to the ANSI code page: on a Western code page a Greek or CJK letter in the user's Desktop
# path, the ChartDesk folder or the data folder became "?" in the shortcut, or the shortcut could
# not be saved at all (checked on this machine, code page 1252).
PS_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
namespace ChartDeskLnk {
  [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int cch, IntPtr findData, uint flags);
    void GetIDList(out IntPtr pidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int cch);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int cch);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int cch);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short hotkey);
    void SetHotkey(short hotkey);
    void GetShowCmd(out int showCmd);
    void SetShowCmd(int showCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int cch, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
    void Resolve(IntPtr hwnd, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
  }
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  class ShellLink {}
  public static class Lnk {
    public static void Write(string path, string target, string args, string dir, string icon, int index, string desc) {
      IShellLinkW l = (IShellLinkW)new ShellLink();
      try {
        l.SetPath(target); l.SetArguments(args); l.SetWorkingDirectory(dir);
        l.SetIconLocation(icon, index); l.SetDescription(desc); l.SetShowCmd(1);
        ((IPersistFile)l).Save(path, true);
      } finally { Marshal.ReleaseComObject(l); }
    }
    public static string[] Read(string path) {
      IShellLinkW l = (IShellLinkW)new ShellLink();
      try {
        ((IPersistFile)l).Load(path, 0);
        StringBuilder t = new StringBuilder(32768), a = new StringBuilder(32768), w = new StringBuilder(32768),
                      i = new StringBuilder(32768), d = new StringBuilder(32768);
        int idx;
        l.GetPath(t, t.Capacity, IntPtr.Zero, 4); l.GetArguments(a, a.Capacity);
        l.GetWorkingDirectory(w, w.Capacity); l.GetIconLocation(i, i.Capacity, out idx);
        l.GetDescription(d, d.Capacity);
        return new string[] { t.ToString(), a.ToString(), w.ToString(), i.ToString() + "," + idx, d.ToString() };
      } finally { Marshal.ReleaseComObject(l); }
    }
  }
}
'@
$jobs = ConvertFrom-Json $env:CD_JOBS
$out = @()
foreach ($j in $jobs) {
  $r = [ordered]@{ path = $j.path; ok = $false; exists = $false }
  try {
    if ($env:CD_OP -eq 'write') {
      [ChartDeskLnk.Lnk]::Write($j.path, $j.target, $j.arguments, $j.workingDirectory, $j.iconPath,
                                [int]$j.iconIndex, $j.description)
    }
    if (Test-Path -LiteralPath $j.path -PathType Leaf) {
      $v = [ChartDeskLnk.Lnk]::Read($j.path)
      $r.exists = $true
      $r.target = $v[0]
      $r.arguments = $v[1]
      $r.workingDirectory = $v[2]
      $r.icon = $v[3]
      $r.description = $v[4]
    }
    $r.ok = $true
  } catch {
    $r.exists = [bool](Test-Path -LiteralPath $j.path -PathType Leaf)
    $r.error = $_.Exception.Message
  }
  $out += [pscustomobject]$r
}
$json = ConvertTo-Json -InputObject @($out) -Compress -Depth 3
[regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
"""


def powershell_exe(env=None):
    env = os.environ if env is None else env
    sysroot = env.get("SystemRoot") or env.get("WINDIR") or r"C:\Windows"
    exe = os.path.join(sysroot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    return exe if os.path.isfile(exe) else "powershell.exe"


def run_powershell(op, jobs, run=subprocess.run):
    """-> list of {path, ok, exists, target, arguments, workingDirectory, icon, description, error}."""
    enc = base64.b64encode(PS_SCRIPT.encode("utf-16-le")).decode("ascii")
    env = {**os.environ, "CD_OP": op, "CD_JOBS": json.dumps(jobs)}
    kw = {"creationflags": CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        p = run([powershell_exe(), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-EncodedCommand", enc], capture_output=True, env=env, timeout=PS_TIMEOUT,
                stdin=subprocess.DEVNULL, **kw)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ShortcutError(500, "shortcut_failed", f"PowerShell could not be run ({e})") from None
    text = (p.stdout or b"").decode("ascii", "replace").strip()
    try:
        out = json.loads(text)
    except ValueError:
        err = (p.stderr or b"").decode("utf-8", "replace").strip().splitlines()
        raise ShortcutError(500, "shortcut_failed", "PowerShell did not answer as expected"
                            + (f": {err[-1][:300]}" if err else "")) from None
    if isinstance(out, dict):
        out = [out]
    return out


# ---- the routes ------------------------------------------------------------------------------------
class Shortcuts:
    def __init__(self, root, userdata_dir=None, default_userdata=None, test_dirs=False,
                 kind=None, folders=None, powershell=run_powershell, python=None,
                 links=None, chmod=os.chmod):
        self.root = os.path.abspath(root)
        self.userdata_dir = userdata_dir
        self.default_userdata = default_userdata or os.path.join(self.root, "userdata")
        self.test_dirs = test_dirs
        self.kind = kind or platform_kind()
        self._folders = folders                    # tests: a fixed {"desktop", "startMenu"[, "applications"]}
        self.powershell = powershell
        self.python = python or sys.executable
        self.links = links or Links()              # macOS: the Desktop entry (a symbolic link)
        self.chmod = chmod                         # macOS: the app's script is made executable
        self.icns = os.path.join(self.root, "icons", APP_ICON)
        self.lock = threading.Lock()

    def handle(self, method, path, query, body, port):
        """-> (status, body bytes, headers)."""
        try:
            if path != PATH:
                return 404, json.dumps({"error": "unknown_route"}).encode("utf-8"), dict(JSON_HEADERS)
            if method not in ("GET", "POST", "DELETE"):
                return 405, json.dumps({"error": "method not allowed"}).encode("utf-8"), {
                    **JSON_HEADERS, "Allow": "GET, POST, DELETE"}
            target_dir = self._target_dir(query)
            if method == "GET":
                if body:
                    raise BadRequest("GET takes no body")
                out = self.status(port, target_dir)
            elif method == "POST":
                out = self.create(port, self._create_options(body), target_dir)
            else:
                if body not in (b"", b"{}"):
                    raise BadRequest("DELETE takes no body")
                out = self.remove(target_dir)
            return 200, json.dumps(out).encode("utf-8"), dict(JSON_HEADERS)
        except BadRequest as e:
            return 400, json.dumps({"error": "bad_request", "detail": str(e)}).encode("utf-8"), dict(JSON_HEADERS)
        except ShortcutError as e:
            return e.status, e.body(), dict(JSON_HEADERS)

    # -- request parsing --
    def _target_dir(self, query):
        try:
            qs = urllib.parse.parse_qs(query or "", keep_blank_values=True, strict_parsing=bool(query),
                                       max_num_fields=4)
        except ValueError:
            raise BadRequest("malformed query string") from None
        unknown = set(qs) - {"target_dir"}
        if unknown:
            raise BadRequest(f"unknown parameter {sorted(unknown)[0]!r}")
        values = qs.get("target_dir")
        if not self.test_dirs:
            if values is not None:
                raise BadRequest("target_dir is only accepted by a server started with --allow-test-dirs "
                                 "(tests); the shortcut always goes on your own Desktop")
            return None
        if not values or len(values) != 1 or not values[0]:
            raise BadRequest("this server was started with --allow-test-dirs: every request must name a "
                             "target_dir, so a test never touches the real Desktop or Start menu")
        d = values[0]
        if not os.path.isabs(d) or not os.path.isdir(d):
            raise BadRequest("target_dir must be an existing folder, given as an absolute path")
        return os.path.abspath(d)

    @staticmethod
    def _create_options(body):
        if not body:
            return {"startMenu": False}
        try:
            obj = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise BadRequest("the body must be JSON") from None
        if not isinstance(obj, dict):
            raise BadRequest("the body must be a JSON object")
        unknown = set(obj) - {"startMenu"}
        if unknown:
            raise BadRequest(f"unknown field {sorted(unknown)[0]!r} (the server decides every path)")
        sm = obj.get("startMenu", False)
        if not isinstance(sm, bool):
            raise BadRequest("startMenu must be true or false")
        return {"startMenu": sm}

    # -- helpers --
    def folders(self, target_dir):
        if target_dir:
            return test_folders(self.kind, target_dir)
        if self._folders is not None:
            return self._folders
        return real_folders(self.kind)

    def options(self, port):
        return launcher_options(port, self.userdata_dir, self.default_userdata)

    def _need_supported(self):
        if self.kind not in FILE_NAMES:
            raise ShortcutError(501, "unsupported", f"ChartDesk cannot make shortcuts on this system "
                                                    f"({sys.platform}); use Install from the browser")

    def _read(self, paths):
        """{path: info} for existing shortcut files (info has exists, and target/arguments/... or text)."""
        found = [p for p in paths if p and os.path.isfile(p)]
        if not found:
            return {}
        if self.kind == "windows":
            rows = self.powershell("read", [{"path": p} for p in found])
            return {r.get("path"): r for r in rows}
        out = {}
        for p in found:
            try:
                with open(p, encoding="utf-8", errors="replace") as f:
                    out[p] = {"path": p, "ok": True, "exists": True, "text": f.read(20000)}
            except OSError as e:
                out[p] = {"path": p, "ok": False, "exists": True, "error": str(e)}
        return out

    # -- GET --
    def status(self, port, target_dir=None):
        """Each place: {path, exists, ours}. `ours` is decided exactly as create() and remove() decide
        it (is_ours on the file read back), so the dialog offers Remove / "Create it again" only for
        ChartDesk's own shortcut and can explain a foreign file of the same name up front. Reading
        costs a PowerShell run on Windows, but only when a file is there. `python`: the Python
        that runs this server (python_info), for the page's macOS prerequisite line."""
        if self.kind == "macos":
            with self.lock:
                return self._mac_status(port, target_dir)
        supported = self.kind in FILE_NAMES
        paths = shortcut_paths(self.kind, self.folders(target_dir)) if supported else {"desktop": None, "startMenu": None}
        with self.lock:                              # not while create/remove is rewriting a file
            existing = self._read([p for p in paths.values() if p]) if supported else {}
        info = {}
        for w, p in paths.items():
            cur = existing.get(p) if p else None
            info[w] = ({"path": p, "exists": bool(cur and cur.get("exists")), "ours": is_ours(self.kind, cur)}
                       if p else None)
        launcher = os.path.join(self.root, "launch", "ChartDesk.vbs" if self.kind == "windows" else "launch.py")
        return {"platform": self.kind, "supported": supported, "desktop": info["desktop"],
                "startMenu": info["startMenu"], "startMenuLabel": MENU_LABEL.get(self.kind),
                "launcher": launcher, "options": self.options(port), "testDirs": bool(target_dir),
                "python": python_info(self.kind, self.python)}

    # -- POST --
    def create(self, port, opts, target_dir=None):
        self._need_supported()
        if self.kind == "macos":
            with self.lock:
                return self._mac_create(port, target_dir)
        with self.lock:
            folders = self.folders(target_dir)
            paths = shortcut_paths(self.kind, folders)
            wanted = [("desktop", paths["desktop"])]
            if opts["startMenu"] and paths["startMenu"]:
                wanted.append(("startMenu", paths["startMenu"]))
            if not paths["desktop"]:
                raise ShortcutError(500, "shortcut_failed", "ChartDesk could not find your Desktop folder")
            for _, p in wanted:
                folder = os.path.dirname(p)
                if target_dir and not os.path.isdir(folder):
                    os.makedirs(folder, exist_ok=True)       # only ever inside target_dir
                if not os.path.isdir(folder):
                    raise ShortcutError(500, "shortcut_failed", f"the folder {folder} does not exist")
            existing = self._read([p for _, p in wanted])
            skipped = []
            for where, p in list(wanted):
                cur = existing.get(p)
                if not (cur and cur.get("exists")) or is_ours(self.kind, cur):
                    continue
                if where == "desktop":
                    # the shortcut this button is for cannot be made: say so, write nothing
                    raise ShortcutError(409, "not_ours", foreign_detail(p), path=p, where=where)
                # the optional menu spot: leave the other file alone, still make the Desktop one
                wanted.remove((where, p))
                skipped.append({"where": where, "path": p, "reason": foreign_reason(p)})
            created = (self._write_windows(wanted, port) if self.kind == "windows"
                       else self._write_files(wanted, port))
            for c in created:
                c["replaced"] = c["path"] in existing
            if opts["startMenu"] and not paths["startMenu"]:
                skipped.append({"where": "startMenu", "reason": "this system has no Start menu folder for it"})
            return {"platform": self.kind, "created": created, "skipped": skipped}

    def _write_windows(self, wanted, port):
        spec = windows_spec(self.root, self.options(port))
        rows = self.powershell("write", [{"path": p, **spec} for _, p in wanted])
        by_path = {r.get("path"): r for r in rows}
        out = []
        for where, p in wanted:
            r = by_path.get(p) or {}
            if not r.get("ok") or not r.get("exists"):
                raise ShortcutError(500, "shortcut_failed", f"Windows did not create {p}"
                                    + (f": {r['error']}" if r.get("error") else ""))
            if (os.path.normcase(r.get("target") or "") != os.path.normcase(spec["target"])
                    or (r.get("arguments") or "") != spec["arguments"]):
                raise ShortcutError(500, "shortcut_failed", f"{p} was written but reads back differently")
            out.append({"where": where, "path": p, "target": r.get("target"), "arguments": r.get("arguments"),
                        "workingDirectory": r.get("workingDirectory"), "icon": r.get("icon")})
        return out

    def _write_files(self, wanted, port):
        opts = self.options(port)
        text = desktop_entry_text(self.python, self.root, opts)
        out = []
        for where, p in wanted:
            atomic_text(p, text)
            try:
                os.chmod(p, 0o755)                 # file managers run only executable files
            except OSError:
                pass
            launcher = os.path.join(self.root, "launch", "launch.py")
            out.append({"where": where, "path": p, "target": self.python,
                        "arguments": " ".join(shlex.quote(a) for a in [launcher, *opts]),
                        "workingDirectory": self.root,
                        "icon": os.path.join(self.root, "icons", "chartdesk-512.png")})
        return out

    # -- macOS (final audit, part MAC): ~/Applications/ChartDesk.app + a Desktop link to it --
    def _mac_places(self, target_dir):
        return mac_paths(self.folders(target_dir))

    def _desk_link_ours(self, desk, app):
        """The Desktop entry is ChartDesk's: a symbolic link to the app's path, or to another
        ChartDesk.app that ChartDesk made. A real file or folder of that name never is."""
        target = self.links.read(desk)
        return bool(target) and (target == app or is_our_app(read_app(target)))

    def _legacy_ours(self, legacy):
        if not legacy or not os.path.isfile(legacy) or os.path.islink(legacy):
            return False
        return is_ours("macos", self._read([legacy]).get(legacy))

    def _mac_status(self, port, target_dir):
        p = self._mac_places(target_dir)
        app = read_app(p["applications"]) if p["applications"] else {"exists": False}
        apps = ({"path": p["applications"], "exists": bool(app.get("exists")), "ours": is_our_app(app)}
                if p["applications"] else None)
        desk = None
        if p["desktop"]:
            there = self.links.exists(p["desktop"])
            desk = {"path": p["desktop"], "exists": there,
                    "ours": there and self._desk_link_ours(p["desktop"], p["applications"])}
        legacy = None
        if p["legacy"] and os.path.lexists(p["legacy"]):
            legacy = {"path": p["legacy"], "exists": True, "ours": self._legacy_ours(p["legacy"])}
        return {"platform": "macos", "supported": True, "applications": apps, "desktop": desk,
                "startMenu": None, "startMenuLabel": None, "legacy": legacy,
                "launcher": os.path.join(self.root, "launch", "launch.py"), "options": self.options(port),
                "testDirs": bool(target_dir), "python": python_info("macos", self.python)}

    def _mac_create(self, port, target_dir):
        p = self._mac_places(target_dir)
        app_path, desk = p["applications"], p["desktop"]
        if not app_path:
            raise ShortcutError(500, "shortcut_failed", "ChartDesk could not find your Applications folder")
        cur = read_app(app_path)
        if cur.get("exists") and not is_our_app(cur):
            # the app this button is for cannot be made: say so, write nothing
            raise ShortcutError(409, "not_ours", app_foreign_detail(app_path), path=app_path, where="applications")
        try:
            os.makedirs(os.path.dirname(app_path), exist_ok=True)   # ~/Applications: the user's own
            opts = self.options(port)
            script = write_app_bundle(app_path, self.python, self.root, opts, port, self.icns, self.chmod)
        except OSError as e:
            raise ShortcutError(500, "shortcut_failed", f"{app_path} could not be written ({e})") from None
        launcher = os.path.join(self.root, "launch", "launch.py")
        created = [{"where": "applications", "path": app_path, "target": self.python,
                    "arguments": " ".join(shlex.quote(a) for a in [launcher, "--gui", *opts]),
                    "workingDirectory": self.root, "script": script,
                    "icon": os.path.join(app_path, "Contents", "Resources", APP_ICON),
                    "replaced": bool(cur.get("exists"))}]
        skipped, retired = [], []
        if not desk or not os.path.isdir(os.path.dirname(desk)):
            skipped.append({"where": "desktop", "reason": "ChartDesk could not find your Desktop folder"})
        elif self.links.exists(desk) and not self._desk_link_ours(desk, app_path):
            skipped.append({"where": "desktop", "path": desk, "reason": foreign_reason(desk)})
        else:
            there = self.links.exists(desk)
            try:
                self.links.make(app_path, desk)
            except OSError as e:
                skipped.append({"where": "desktop", "path": desk,
                                "reason": f"the link to the app could not be made ({e})"})
            else:
                created.append({"where": "desktop", "path": desk, "target": app_path, "replaced": there})
        if self._legacy_ours(p["legacy"]):
            try:
                os.remove(p["legacy"])
                retired.append({"where": "desktop", "path": p["legacy"]})
            except OSError:
                pass
        return {"platform": "macos", "created": created, "skipped": skipped, "retired": retired}

    def _mac_remove(self, target_dir):
        p = self._mac_places(target_dir)
        removed, kept = [], []
        desk, app_path = p["desktop"], p["applications"]
        if desk and self.links.exists(desk):
            if self._desk_link_ours(desk, app_path):
                try:
                    self.links.remove(desk)
                except OSError as e:
                    raise ShortcutError(500, "shortcut_failed", f"{desk} could not be removed ({e})") from None
                removed.append({"where": "desktop", "path": desk})
            else:
                kept.append({"where": "desktop", "path": desk, "reason": "not made by ChartDesk"})
        cur = read_app(app_path) if app_path else {"exists": False}
        if cur.get("exists"):
            if is_our_app(cur):
                try:
                    shutil.rmtree(app_path)
                except OSError as e:
                    raise ShortcutError(500, "shortcut_failed", f"{app_path} could not be removed ({e})") from None
                removed.append({"where": "applications", "path": app_path})
            else:
                kept.append({"where": "applications", "path": app_path, "reason": "not made by ChartDesk"})
        if self._legacy_ours(p["legacy"]):
            try:
                os.remove(p["legacy"])
            except OSError as e:
                raise ShortcutError(500, "shortcut_failed", f"{p['legacy']} could not be removed ({e})") from None
            removed.append({"where": "desktop", "path": p["legacy"]})
        return {"platform": "macos", "removed": removed, "kept": kept}

    # -- DELETE --
    def remove(self, target_dir=None):
        self._need_supported()
        if self.kind == "macos":
            with self.lock:
                return self._mac_remove(target_dir)
        with self.lock:
            paths = shortcut_paths(self.kind, self.folders(target_dir))
            existing = self._read([p for p in paths.values() if p])
            removed, kept = [], []
            for where, p in paths.items():
                cur = existing.get(p) if p else None
                if not cur:
                    continue
                if not is_ours(self.kind, cur):
                    kept.append({"where": where, "path": p, "reason": "not made by ChartDesk"})
                    continue
                try:
                    os.remove(p)
                except OSError as e:
                    raise ShortcutError(500, "shortcut_failed", f"{p} could not be removed ({e})") from None
                removed.append({"where": where, "path": p})
            return {"platform": self.kind, "removed": removed, "kept": kept}


def atomic_text(path, text):
    folder = os.path.dirname(path)
    fd, tmp = tempfile.mkstemp(prefix=".chartdesk-", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
