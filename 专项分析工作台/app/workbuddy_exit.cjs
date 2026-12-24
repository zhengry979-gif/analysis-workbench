// 由 workbuddy.py 在启动 WorkBuddy 命令行时预先加载：工作台关掉（标准输入断开）后让它跟着退出。
// 它带着本机服务运行时不会自己退出，不加这个，工作台每次被强制关闭都会留下一个后台进程。
if (process.argv.includes("--acp")) {
  const quit = () => setTimeout(() => process.exit(0), 500);
  process.stdin.once("end", quit);
  process.stdin.once("close", quit);
}
