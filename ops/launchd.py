"""Generate a launchd plist as the target account. Installation is a separate step."""
import os
import pathlib
import plistlib
import pwd
import shutil
import sys

if os.getuid() == 0:
    sys.exit("Run this generator as the unprivileged bot account.")
account = pwd.getpwuid(os.getuid())
home = pathlib.Path(account.pw_dir)
lib = home / ".local/lib/piteser"
state = home / ".local/share/piteser"
node = shutil.which("node")
if not node or not os.path.isabs(node):
    sys.exit("Put Node.js 24 on PATH before generating the plist.")

plistlib.dump({
    "Label": "io.github.piteser.bot",
    "UserName": account.pw_name,
    "WorkingDirectory": str(state),
    "EnvironmentVariables": {"HOME": str(home), "PATH": str(pathlib.Path(node).parent) + ":/usr/bin:/bin"},
    "ProgramArguments": [node, str(lib / "service.mts")],
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 30,
    "ExitTimeOut": 15,
    "Umask": 0o077,
    "StandardOutPath": str(state / "service.log"),
    "StandardErrorPath": str(state / "service.log"),
}, sys.stdout.buffer)
