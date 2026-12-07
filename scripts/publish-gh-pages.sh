#!/usr/bin/env bash
#
# 把產生好的靜態網站推上 GitHub Pages 的來源分支（預設 gh-pages）。
#
#   scripts/publish-gh-pages.sh [靜態網站目錄]      # 預設 dist
#
# 每次都用全新的 orphan commit 覆蓋整個分支，不保留歷史：避免靜態產物累積讓 clone 膨脹。
# 要看舊版就用舊 commit 重新產生，原始程式碼與文件才是真正的來源。
#
# 環境變數（都可選）：
#   GH_PAGES_REMOTE            推到哪裡；預設 origin。CI 裡換成帶 token 的網址或 deploy key 的 SSH 網址。
#   GH_PAGES_BRANCH            分支名稱；預設 gh-pages。
#   GH_PAGES_CNAME             自訂網域。orphan 快照會洗掉 CNAME 檔，有自訂網域就一定要設。
#   GH_PAGES_SIZE_LIMIT_BYTES  容量上限，達到就中止、什麼都不推；預設 900000000（900 MB）。
#   GH_PAGES_SIZE_WARN_BYTES   容量警告線；預設 700000000（700 MB）。
#   GH_PAGES_FORBID_REGEX      相對路徑符合這個 ERE 就中止。
#
# commit 身分固定 github-actions[bot]，不吃本機 git config。
# 寫法相容 macOS 內建 bash 3.2：變數一律加大括號。
# 來源：qwe953751/Investment Skill/github-pages-static-publish/publish-gh-pages.sh。

set -euo pipefail

site=${1:-dist}
branch=${GH_PAGES_BRANCH:-gh-pages}
size_limit=${GH_PAGES_SIZE_LIMIT_BYTES:-900000000}
size_warn=${GH_PAGES_SIZE_WARN_BYTES:-700000000}
forbid=${GH_PAGES_FORBID_REGEX:-}

if [ ! -f "${site}/index.html" ]; then
    echo "找不到 ${site}/index.html，請先執行 build 產生靜態網站。" >&2
    exit 1
fi

remote=${GH_PAGES_REMOTE:-}
if [ -z "${remote}" ]; then
    remote=$(git remote get-url origin 2>/dev/null) || {
        echo "沒有設定 GH_PAGES_REMOTE，目前目錄也不是有 origin 的 git repo。" >&2
        exit 1
    }
fi

version=$(python3 -I -c '
import json, sys
try:
    manifest = json.load(open(sys.argv[1], encoding="utf-8"))
    print(manifest.get("version", "?"))
except FileNotFoundError:
    print("（沒有 manifest.json）")
' "${site}/manifest.json")

work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT

cp -R "${site}/." "${work}/"
rm -rf "${work}/.git"

# 不讓 Pages 用 Jekyll 處理，否則底線開頭的檔名與資料夾會被吃掉。
touch "${work}/.nojekyll"

if [ -n "${GH_PAGES_CNAME:-}" ]; then
    printf '%s\n' "${GH_PAGES_CNAME}" > "${work}/CNAME"
fi

# 容量守門：量「真正要推出去的內容」。GitHub Pages 網站上限是 1 GB。
python3 -I - "${work}" "${size_limit}" "${size_warn}" "${forbid}" <<'PY'
import os
import re
import sys

root, limit, warn, forbid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
pattern = re.compile(forbid) if forbid else None
groups = {}
forbidden = []

for directory, subdirectories, names in os.walk(root):
    subdirectories[:] = [name for name in subdirectories if name != '.git']
    for name in names:
        path = os.path.join(directory, name)
        relative = os.path.relpath(path, root).replace(os.sep, '/')
        size = os.lstat(path).st_size
        parts = relative.split('/')
        group = '/'.join(parts[:2]) + '/' if len(parts) > 2 else (parts[0] + '/' if len(parts) == 2 else './')
        files, total = groups.get(group, (0, 0))
        groups[group] = (files + 1, total + size)
        if pattern and pattern.search(relative):
            forbidden.append(relative)

total = sum(size for _, size in groups.values())
count = sum(files for files, _ in groups.values())
print(f'容量守門：準備推送 {count} 個檔案，合計 {total / 1e6:.2f} MB（警告 {warn / 1e6:.0f} MB、上限 {limit / 1e6:.0f} MB）')
for group, (files, size) in sorted(groups.items(), key=lambda item: -item[1][1])[:12]:
    print(f'  {group:<32} {size / 1e6:8.2f} MB  {files:6d} 檔')
sys.stdout.flush()

if forbidden:
    print(f'::error::有 {len(forbidden)} 個檔案符合禁止規則（例如 {forbidden[0]}）；請用全新的空目錄重新產生。', file=sys.stderr)
    sys.exit(1)
if total >= limit:
    print(f'::error::網站 {total / 1e6:.2f} MB 已達上限 {limit / 1e6:.0f} MB，不推送。', file=sys.stderr)
    sys.exit(1)
if total >= warn:
    print(f'::warning::網站 {total / 1e6:.2f} MB 已超過警告線 {warn / 1e6:.0f} MB；再加靜態資源前先量容量。')
PY

cd "${work}"
git init -q -b "${branch}"
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git add -A
git commit -qm "更新網站快照 ${version}"
git push -qf "${remote}" "${branch}"

echo "已發布快照 ${version} 到 ${branch}"
