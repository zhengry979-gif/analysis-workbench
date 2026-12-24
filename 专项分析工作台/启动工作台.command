#!/bin/zsh
# 专项分析工作台：双击启动（仅本机 127.0.0.1:8766）
# 端口已被旧的工作台进程占用时，先停掉旧进程再启动，确保用上最新代码；被其他程序占用则提示后退出。
cd "$(dirname "$0")"
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
PORT="${WORKBENCH_PORT:-8766}"

for pid in $(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null); do
  cmd="$(ps -o command= -p "$pid" 2>/dev/null)"
  cwd="$(printf '%b' "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')")"  # lsof 会把中文路径转义成 \xNN
  if [[ "$cmd" == *"app/server.py"* && "$cwd" == "$PWD" ]]; then
    echo "发现旧的工作台进程（PID $pid），正在重启…"
    kill "$pid"
    for i in {1..20}; do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid"
  else
    echo "端口 $PORT 被其他程序占用：$cmd"
    echo "可关闭该程序，或用 WORKBENCH_PORT=其他端口 重新启动。"
    read -k1 "?按任意键退出"
    exit 1
  fi
done

# 启动前给代码拍一张快照（本机 git）。首次启动自动建库；没装 git 或提交失败都不影响启动。
if command -v git >/dev/null 2>&1; then
  [ -d .git ] || git init -q >/dev/null 2>&1
  git add -A >/dev/null 2>&1
  git -c user.name="workbench" -c user.email="workbench@localhost" \
    commit -q -m "启动前快照 $(date '+%Y-%m-%d %H:%M')" >/dev/null 2>&1 || true
fi

exec python3 -B -X utf8 app/server.py --port "$PORT" --open
