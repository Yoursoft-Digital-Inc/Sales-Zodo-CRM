#!/usr/bin/env python3
"""Puts one key in the live backend/.env. The value comes in on standard input and is never printed.

usage: set-live-key.py <env file> ANTHROPIC_API_KEY < key
Only that line changes; the file keeps its owner and permissions, and is replaced in one step.
"""
import os
import re
import stat
import sys
import tempfile

ALLOWED = {"ANTHROPIC_API_KEY": re.compile(r"sk-ant-[A-Za-z0-9_-]{20,300}")}


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[2] not in ALLOWED:
        print("usage: set-live-key.py <env file> <allowed key name>", file=sys.stderr)
        return 2
    name = sys.argv[2]
    path = os.path.realpath(sys.argv[1])
    value = sys.stdin.read().strip()
    if not ALLOWED[name].fullmatch(value):
        print(f"{name} was not changed: the value does not look like this kind of key.", file=sys.stderr)
        return 1
    if not os.path.isfile(path):
        print(f"{name} was not changed: the live settings file was not found.", file=sys.stderr)
        return 1
    with open(path, encoding="utf-8", newline="") as file:
        old = file.read()
    ending = "\r\n" if "\r\n" in old else "\n"
    line = re.compile(rf"\s*(?:export\s+)?{name}\s*=")
    kept, placed = [], False
    for row in old.splitlines():
        if not line.match(row):
            kept.append(row)
        elif not placed:  # the first one is replaced where it stands, later ones would win and are dropped
            kept.append(f"{name}={value}")
            placed = True
    if not placed:
        kept.append(f"{name}={value}")
    new = ending.join(kept) + ending
    if new == old:
        print(f"{name} is already up to date.")
        return 0
    info = os.stat(path)
    handle, temporary = tempfile.mkstemp(prefix=".env-", dir=os.path.dirname(path))
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="") as file:
            file.write(new)
            file.flush()
            os.fsync(file.fileno())
        os.chmod(temporary, stat.S_IMODE(info.st_mode))
        if (info.st_uid, info.st_gid) != (os.stat(temporary).st_uid, os.stat(temporary).st_gid):
            os.chown(temporary, info.st_uid, info.st_gid)
        os.replace(temporary, path)
    except BaseException:
        if os.path.exists(temporary):
            os.unlink(temporary)
        raise
    print(f"{name} was saved in the live settings.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
