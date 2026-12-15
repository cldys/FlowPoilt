#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
compose() {
  docker compose --env-file /dev/null -p flowpilot-portfolio -f compose.yaml "$@"
}
case "${1:-}" in
  start) compose up --build --wait --wait-timeout 150 ;;
  seed)
    read -rs -p '本地演示账号初始口令（至少 12 位，已有账号保持不变） ' pass
    printf '\n'
    printf '%s' "$pass" | compose exec -T api node delivery/boot.cjs seed ;;
  status) compose ps && curl -fsS http://127.0.0.1:58179/api/health ;;
  stop) compose stop ;;
  *) echo '用法 bash delivery/local.sh start|seed|status|stop' >&2; exit 2 ;;
esac
