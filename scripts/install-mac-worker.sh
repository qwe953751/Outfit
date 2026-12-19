#!/usr/bin/env bash
# 在私人 Mac 安裝或更新 Outfit 常駐 Worker（macOS 內建的 bash 3.2 就能跑）。
#
#   bash scripts/install-mac-worker.sh               複製程式、驗證 CLI、設定裝置帳號並啟動
#   bash scripts/install-mac-worker.sh --files-only  只複製程式，不碰帳號和背景服務
#   bash scripts/install-mac-worker.sh --uninstall   停止並移除背景服務（程式、設定和鑰匙圈保留）
#
# 程式放在 ~/Library/Application Support/Outfit/worker，不跟著 repo 目錄變動；改到 Worker 程式後要重跑一次。
# 密碼只存進 macOS 鑰匙圈，設定檔 ~/.config/outfit/worker.env 只有本人可讀。
set -euo pipefail

LABEL=com.outfit.chat-worker
SERVICE=outfit-chat-worker
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${HOME}/Library/Application Support/Outfit/worker"
ENV_FILE="${HOME}/.config/outfit/worker.env"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="${HOME}/Library/Logs/Outfit"
MODE="${1:-}"

say() { printf '[Outfit Worker 安裝] %s\n' "$*"; }
die() { printf '[Outfit Worker 安裝] 停止：%s\n' "$*" >&2; exit 1; }

case "${MODE}" in ''|--files-only|--uninstall) ;; *) die "不認得的參數 ${MODE}" ;; esac

if [[ "${MODE}" == --uninstall ]]; then
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
  rm -f "${PLIST}"
  say "背景服務已移除。程式在 ${APP_DIR}，設定在 ${ENV_FILE}。"
  exit 0
fi

NODE="$(command -v node || true)"
[[ -n "${NODE}" ]] || die '找不到 node，請先安裝 Node.js 24 以上'
[[ "$("${NODE}" -p 'Number(process.versions.node.split(".")[0]) >= 24')" == true ]] || die "需要 Node.js 24 以上，目前是 $("${NODE}" -v)"

# 先放到旁邊的新目錄，確認載得起來才替換，失敗時原本的版本還在。
STAGE="${APP_DIR}.new"
rm -rf "${STAGE}"
mkdir -p "${STAGE}/worker" "${STAGE}/supabase/functions/outfit-sync"
cp "${REPO}"/worker/*.mjs "${STAGE}/worker/"
cp "${REPO}"/supabase/functions/outfit-sync/*.mjs "${STAGE}/supabase/functions/outfit-sync/"
printf '%s\n' '{ "name": "outfit-chat-worker", "private": true, "type": "module" }' > "${STAGE}/package.json"
COMMIT="$(git -C "${REPO}" rev-parse HEAD 2>/dev/null || echo unknown)"
[[ -z "$(git -C "${REPO}" status --porcelain -- worker supabase/functions/outfit-sync 2>/dev/null)" ]] || COMMIT="${COMMIT}-dirty"
printf '%s\n' "${COMMIT}" > "${STAGE}/PUBLISHED_COMMIT"
cat > "${STAGE}/run.sh" <<'RUN'
#!/usr/bin/env bash
# 由 LaunchAgent 執行。設定讀本人的設定檔，密碼讀鑰匙圈。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
set -a
# shellcheck disable=SC1091
source "${HOME}/.config/outfit/worker.env"
set +a
OUTFIT_WORKER_PASSWORD="$(security find-generic-password -s outfit-chat-worker -a "${OUTFIT_WORKER_EMAIL}" -w)"
export OUTFIT_WORKER_PASSWORD
echo "發布提交 $(cat PUBLISHED_COMMIT)"
exec "${OUTFIT_NODE_PATH}" worker/worker.mjs
RUN
chmod 700 "${STAGE}/run.sh"
VERSION="$("${NODE}" "${STAGE}/worker/worker.mjs" --version)" || die '複製出來的 Worker 無法載入'
[[ "${VERSION}" == '[Outfit Worker v'* ]] || die '複製出來的 Worker 沒有回報版本'
rm -rf "${APP_DIR}"
mv "${STAGE}" "${APP_DIR}"
say "程式已放到 ${APP_DIR}｜${VERSION}｜提交 ${COMMIT}"
[[ "${MODE}" != --files-only ]] || exit 0

[[ "$(uname -s)" == Darwin ]] || die '背景服務只支援 macOS'
CODEX="${OUTFIT_CODEX_PATH:-$(command -v codex || true)}"
BUNDLED=/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
[[ -n "${CODEX}" || ! -x "${BUNDLED}" ]] || CODEX="${BUNDLED}"
[[ -x "${CODEX}" ]] || die '找不到 Codex CLI。請安裝 ChatGPT App 或 Codex CLI，或設定 OUTFIT_CODEX_PATH'
AGY="${OUTFIT_AGY_PATH:-$(command -v agy || true)}"
[[ -x "${AGY}" ]] || die '找不到 Antigravity CLI（agy）。請先安裝並登入，或設定 OUTFIT_AGY_PATH'

say '用合成色票確認兩個模型都能用（約一分鐘）'
for MODEL in gpt gemini; do
  (cd "${APP_DIR}" && OUTFIT_CODEX_PATH="${CODEX}" OUTFIT_AGY_PATH="${AGY}" "${NODE}" worker/worker.mjs --verify "${MODEL}") ||
    die "${MODEL} 驗證沒有通過。cli_auth 代表要重新登入：codex login 或 agy acp --login"
done

EMAIL="$(sed -n 's/^OUTFIT_WORKER_EMAIL=//p' "${ENV_FILE}" 2>/dev/null | tr -d "'" || true)"
if [[ -z "${EMAIL}" ]]; then
  [[ -t 0 ]] || die '還沒設定裝置帳號。請在終端機視窗執行這支腳本，依提示輸入 Mac 裝置帳號和密碼'
  read -r -p 'Mac 裝置帳號（email）：' EMAIL
fi
[[ "${EMAIL}" =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || die '裝置帳號要是 email 格式'
if ! security find-generic-password -s "${SERVICE}" -a "${EMAIL}" >/dev/null 2>&1; then
  [[ -t 0 ]] || die '鑰匙圈裡還沒有這個裝置帳號的密碼。請在終端機視窗執行這支腳本'
  say '接下來由 macOS 鑰匙圈詢問密碼（輸入時不會顯示），這支腳本不會看到內容'
  security add-generic-password -s "${SERVICE}" -a "${EMAIL}" -l 'Outfit 聊天 Worker' -w
fi

# 網址與 publishable key 和網站前端相同，本來就是公開的。
SITE="$("${NODE}" --input-type=module -e "
import { readFileSync } from 'node:fs';
const text = readFileSync(process.argv[1], 'utf8');
const url = /https:\/\/[a-z]+\.supabase\.co/.exec(text)?.[0];
const key = /sb_publishable_[A-Za-z0-9_-]+/.exec(text)?.[0];
if (!url || !key) process.exit(1);
console.log(url + ' ' + key);
" "${REPO}/src/cloud/client.ts")" || die '讀不到網站的 Supabase 網址'
mkdir -p "$(dirname "${ENV_FILE}")" "${LOG_DIR}" "$(dirname "${PLIST}")"
(umask 077 && cat > "${ENV_FILE}" <<ENV
OUTFIT_WORKER_DEVICE=mac
OUTFIT_SUPABASE_URL='${SITE% *}'
OUTFIT_SUPABASE_PUBLISHABLE_KEY='${SITE#* }'
OUTFIT_WORKER_EMAIL='${EMAIL}'
OUTFIT_NODE_PATH='${NODE}'
OUTFIT_CODEX_PATH='${CODEX}'
OUTFIT_AGY_PATH='${AGY}'
ENV
)
chmod 600 "${ENV_FILE}"

cat > "${PLIST}" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${APP_DIR}/run.sh</string></array>
  <key>WorkingDirectory</key><string>${APP_DIR}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${LOG_DIR}/chat-worker.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/chat-worker.error.log</string>
</dict>
</plist>
XML
plutil -lint -s "${PLIST}" || die 'LaunchAgent 設定檔格式不正確'

LOG="${LOG_DIR}/chat-worker.log"
BEFORE="$(wc -c < "${LOG}" 2>/dev/null | tr -d ' ' || true)"
launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
for _ in 1 2 3 4 5; do
  launchctl bootstrap "gui/$(id -u)" "${PLIST}" 2>/dev/null && break
  sleep 1
done

# 以 Worker 自己印的啟動訊息為準，「服務執行中」不代表是新版。
for _ in 1 2 3 4 5 6 7 8 9 10; do
  STARTED="$(tail -c "+$((${BEFORE:-0} + 1))" "${LOG}" 2>/dev/null || true)"
  LINE="$(grep -F '已啟動' <<<"${STARTED}" | grep -F "${VERSION%%]*}]" | tail -1 || true)"
  if [[ -n "${LINE}" ]]; then
    say "背景服務已啟動：${LINE}"
    say "記錄檔 ${LOG}"
    exit 0
  fi
  sleep 1
done
die "沒有看到新版的啟動訊息，請查看 ${LOG} 和 ${LOG_DIR}/chat-worker.error.log"
