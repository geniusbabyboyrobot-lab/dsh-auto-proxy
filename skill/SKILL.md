---
name: auto-proxy
description: 在本机网络任务变慢、超时或疑似被墙时，自动判断应直连还是走本机代理；必要时启动已安装的 Clash Verge，并只对当前命令注入 HTTP(S)_PROXY。适用于插件更新、npm/pnpm/pip/git 下载、访问 GitHub/npm/PyPI/HuggingFace、网页抓取失败后的重试，以及用户要求“自动开代理/自动用代理”的场景。
---

# auto-proxy：自动判断并按需使用本机代理

这个技能让 agent 自己判断网络路径，而不是默认挂代理或默认直连。辅助脚本、默认配置都随 DSH 插件 `dsh-auto-proxy` 一起分发，位于本技能的资源目录（见上方 `<skill_resources>` 的 Base directory）。

- 判定脚本：本技能目录下的 `proxy-guard.mjs`
- 默认配置：本技能目录下的 `config.json`（代理端口候选、启动器候选、目标 URL 与超时）
- 用户覆盖配置（可选）：`$DSH_HOME/auto-proxy/config.json`（未设 DSH_HOME 时为 `~/.dsh/auto-proxy/config.json`），同名键覆盖默认值
- 需要 Node 18+（Windows 常见路径 `C:\Program Files\nodejs\node.exe`；若 PATH 中没有 node，用完整路径）

下文用 `<技能目录>` 代指 Base directory，执行时替换成实际路径。

## 什么时候执行

遇到以下任一情况，先运行判定，再决定网络命令怎么发：

1. 任务涉及这些目标的下载/安装/更新/抓取：GitHub、codeload、npm、PyPI、HuggingFace。
2. 第一次直连请求已经超时、卡住、报连接错误，或明显异常慢（例如超过 10 秒没有进展）。
3. 用户说“开代理/用代理/自动判断”。
4. 无需网络的任务（纯本地读写、本地构建）不要调用。

## 判定命令

```powershell
node "<技能目录>\proxy-guard.mjs" decide github
```

`github` 可换成 `codeload`、`npm`、`npmmirror`、`pypi`、`huggingface`。输出 JSON，关键字段：

- `decision: "direct"`：直连可用且不慢，或代理并不更快 → **不要设置代理**，直接执行原命令。
- `decision: "proxy"`：直连失败/太慢，且本机代理已通过真实 HTTPS 探测 → 用 `proxyUrl` 只给**当前这条命令**设置环境变量后执行。
- `decision: "fail"`：直连失败且代理不可用/探测失败 → 不要声称代理已生效；尝试国内镜像/市场自带线路；仍失败就报告 `reason`。
- `proxyStarted: true` 表示脚本刚刚替你启动了 Clash Verge；`proxyAliveBefore` 表示它原本就在监听（直连直接成功时脚本不检查代理，该字段为 null）。
- 只有 `proxyProbe.ok === true` 才允许走代理。TCP 端口在监听不等于代理能出网。

## 在 PowerShell 里给单条命令挂代理

判定为 proxy 后，在**同一个 pwsh 调用**里设置环境变量再执行命令（每次工具调用都是新 shell，环境变量不会跨调用保留）：

```powershell
$pg = "<技能目录>\proxy-guard.mjs"
$d = & node $pg decide github | ConvertFrom-Json
if ($d.decision -eq 'proxy') {
  $p = $d.proxyUrl
  $env:HTTP_PROXY=$p; $env:HTTPS_PROXY=$p; $env:http_proxy=$p; $env:https_proxy=$p; $env:ALL_PROXY=$p; $env:all_proxy=$p
  $env:NO_PROXY='127.0.0.1,localhost,::1'; $env:no_proxy=$env:NO_PROXY
  $env:NODE_USE_ENV_PROXY='1'; $env:npm_config_proxy=$p; $env:npm_config_https_proxy=$p
  Write-Output "route=proxy ($p)"
} elseif ($d.decision -eq 'direct') {
  Write-Output "route=direct"
} else {
  Write-Output "route=fail: $($d.reason)"
  exit 1
}
# 在这里、同一段里执行真正的命令，例如：
# git clone https://github.com/owner/repo.git
```

也可以让脚本代跑命令（会继承判定后的环境）：

```powershell
node "<技能目录>\proxy-guard.mjs" run github -- npm view dshmarket version
```

其他 shell 的环境片段：`node proxy-guard.mjs env github --format=bash` 或 `--format=cmd`。

## 硬规则

- **按目标分别判定**：GitHub 走代理不代表 registry.npmmirror.com 也该走代理；npm 源先测 `npm`，失败再测 `github`，不要一刀切。
- **直连不慢就不用代理**：`decision=direct` 时保持原命令，不额外引入代理变量。
- **只影响当前进程树**：不要改系统代理、不要写用户级 `HTTP_PROXY`、不要改 profile 配置、不要 `setx`。这些除非用户明确要求持久化。
- **不杀进程、不重启用户的代理**：端口不通时最多尝试启动配置里的启动器一次，等 `startWaitMs` 后仍不通就当作不可用。
- **不重试风暴**：同一失败最多判定并重试一次；第二次失败就停下并向用户报告。
- **启动器启动后没端口**：可能是 Clash Verge 没有开启混合端口、安装路径未被自动识别或节点不可用。报告 `status` 结果，不要谎称成功。

## 配置（可选）

默认无需配置。需要改端口、启动器或超时时，在 `$DSH_HOME/auto-proxy/config.json` 写覆盖，例如：

```json
{
  "launcher": "D:\\Program Files\\Clash Verge\\clash-verge.exe",
  "proxyCandidates": ["http://127.0.0.1:7897", "http://127.0.0.1:7890"]
}
```

也可用环境变量 `DSH_AUTO_PROXY_LAUNCHER` 指定启动器路径，或用 `DSH_AUTO_PROXY_CONFIG` 指向另一份配置文件。

## 对 DSH 宿主自身操作的限制（重要）

- 你通过 `pwsh`/`bash` 工具跑的命令会继承你设置的环境变量，上述方案完全生效。
- **宿主自己触发的插件更新（插件管理工具、插件页/市场界面）运行在已经启动的 DSH 宿主进程里**，它们派生的 pnpm/git 继承的是宿主进程的环境，不是你某次 shell 调用里设置的环境变量。因此：
  - 想让宿主派生的 pnpm/git 走代理，需要处于以下之一：① DSH 以带 `HTTPS_PROXY=http://127.0.0.1:7897` 等变量的环境启动（并确保 Clash Verge 已运行）；② Clash Verge 开启 TUN 模式接管系统流量；③ 用户明确同意持久化 git/npm 的代理配置。
  - 在这之前，若用户要你直接更新插件，优先用带代理环境的命令行方式（若本机 DSH CLI 可用）；否则先 `decide github` 让脚本确保 Clash 在跑，再调用宿主工具，并如实说明宿主流量是否确认走了代理（看日志/结果）。
- 不要通过修改 `prompt-inject.md` 或在用户不知情时改宿主配置来绕过这个限制。

## 验证与排查

- `node "<技能目录>\proxy-guard.mjs" status`：查看代理端口是否监听、启动器解析结果与来源、当前 shell 里有哪些代理变量。
- 运行 `run` 后可打印 `$env:HTTPS_PROXY` 或直接依赖目标站点的成功响应来确认。
- 若 `decide` 报 direct 失败、proxy 探测失败：常见原因是 Clash 未运行、端口不同、节点不可用、或该代理只支持 SOCKS。看 `config.json` 的 `proxyCandidates` / 用户覆盖配置修改候选端口。
- 若 `npm` 类更新仍慢但 `decide npm` 为 direct：npm 慢可能出在 pnpm 解析依赖，不一定是线路；可以尝试一次性 `registry=https://registry.npmmirror.com/` 或让宿主走镜像。
