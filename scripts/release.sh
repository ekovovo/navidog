#!/usr/bin/env bash
# Cut a stable release from docs/CHANGELOG.md.
#
# Usage: scripts/release.sh 0.2.0
#        scripts/release.sh v0.2.0
#        scripts/release.sh --self-check
#
# Moves the Unreleased entries under "## <version> - <UTC date>", commits
# docs/CHANGELOG.md, and tags v<version>. Does not push.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
changelog="$root/docs/CHANGELOG.md"

python_main() {
  python3 - "$@" <<'PY'
import sys

class ChangelogError(Exception):
    pass

def promote(text, version, date):
    lines = text.splitlines()
    try:
        start = lines.index("## Unreleased")
    except ValueError:
        raise ChangelogError("docs/CHANGELOG.md has no ## Unreleased section")
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    heading = f"## {version}"
    for line in lines:
        if line == heading or line.startswith(heading + " "):
            raise ChangelogError(f"changelog already has {version}")
    body = lines[start + 1:end]
    while body and not body[0].strip():
        body.pop(0)
    while body and not body[-1].strip():
        body.pop()
    if not body:
        raise ChangelogError("Unreleased has no entries")
    head = lines[:start]
    tail = lines[end:]
    while head and not head[-1].strip():
        head.pop()
    while tail and not tail[0].strip():
        tail.pop(0)
    out = []
    if head:
        out.extend(head)
        out.append("")
    out.append("## Unreleased")
    out.append("")
    out.append(f"## {version} - {date}")
    out.append("")
    out.extend(body)
    if tail:
        out.append("")
        out.extend(tail)
    return "\n".join(out) + "\n"

def self_check():
    sample = "\n".join([
        "# Changelog",
        "",
        "## Unreleased",
        "",
        "- Added notes",
        "- Fixed grid",
        "",
        "## 0.1.0 - 2026-01-01",
        "",
        "- First release",
    ]) + "\n"
    got = promote(sample, "0.2.0", "2026-12-06")
    expect = "\n".join([
        "# Changelog",
        "",
        "## Unreleased",
        "",
        "## 0.2.0 - 2026-12-06",
        "",
        "- Added notes",
        "- Fixed grid",
        "",
        "## 0.1.0 - 2026-01-01",
        "",
        "- First release",
    ]) + "\n"
    if got != expect:
        raise SystemExit("promote moved entries incorrectly:\n" + got)
    if got.index("## Unreleased") >= got.index("## 0.2.0"):
        raise SystemExit("Unreleased is not first")
    if got.index("## 0.2.0") >= got.index("## 0.1.0"):
        raise SystemExit("newer version is not above the older one")
    empty = "\n".join([
        "# Changelog",
        "",
        "## Unreleased",
        "",
        "## 0.1.0 - 2026-01-01",
        "",
        "- First release",
    ]) + "\n"
    try:
        promote(empty, "0.2.0", "2026-12-06")
    except ChangelogError as err:
        if "no entries" not in str(err):
            raise SystemExit(f"unexpected empty-Unreleased error: {err}")
    else:
        raise SystemExit("empty Unreleased was accepted")
    print("release.sh self-check ok")

args = sys.argv[1:]
if args == ["--self-check"]:
    self_check()
    sys.exit(0)
if len(args) != 3:
    raise SystemExit("usage: promote <changelog> <version> <date>")
path, version, date = args
try:
    updated = promote(open(path, encoding="utf-8").read(), version, date)
except ChangelogError as err:
    raise SystemExit(str(err))
with open(path, "w", encoding="utf-8") as fh:
    fh.write(updated)
PY
}

if [[ "${1:-}" == "--self-check" ]]; then
  python_main --self-check
  exit 0
fi

if [[ $# -ne 1 ]]; then
  echo "Usage: scripts/release.sh <version>" >&2
  exit 1
fi

version="${1#v}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Version must be MAJOR.MINOR.PATCH (for example 0.2.0)." >&2
  exit 1
fi

if [[ -n "$(git -C "$root" status --porcelain)" ]]; then
  echo "Working tree is dirty. Commit or stash changes before releasing." >&2
  exit 1
fi

if git -C "$root" rev-parse -q --verify "refs/tags/v${version}" >/dev/null; then
  echo "Tag v${version} already exists." >&2
  exit 1
fi

python_main "$changelog" "$version" "$(date -u +%Y-%m-%d)"

git -C "$root" add -- docs/CHANGELOG.md
git -C "$root" commit -m "$(cat <<EOF
chore(release): ${version}

EOF
)"
git -C "$root" tag "v${version}"
echo "Tagged v${version}."
