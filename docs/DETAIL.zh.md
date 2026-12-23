# Auto proxy：DSH 自动代理技能

`dsh-auto-proxy` 是一个 DeepSeek Harness（DSH）插件，它注册名为 `auto-proxy` 的技能，让 agent 在执行外网命令时**自己判断**该直连还是该走本机代理，而不是默认挂上代理或默认直连。

## 它解决什么问题

本机开着 Clash Verge 等代理软件时，agent 通过 shell 执行的 `git`、`curl`、`npm`、`pnpm`、`pip` 等命令默认不会自动走代理，访问 GitHub、npm、PyPI、Hugging Face 经常变慢或超时；而如果给整个进程或系统全局挂上代理，又会影响不该走代理的本地流量。本插件把这件事收敛到“针对当前这条网络命令做一次判断”：

- 直连够快时保持直连，不引入任何代理变量；
- 直连慢或失败时，找一个真正可用的本机代理，只给这条命令注入环境变量；
- 两条路都不通时如实报告失败，不谎称代理生效。

## 决定流程

1. **直连探测**：对目标地址发起直连请求，超时 3.5 秒；1.8 秒内得到响应即判定为 `direct`。
2. **检查本机代理端口**：直连慢或失败时，依次检查 `127.0.0.1:7897`、`7890`、`10809` 是否在监听。
3. **按需启动 Clash Verge**：没有候选端口在监听时，按配置的启动器路径尝试启动一次（自动探测常见安装位置，或由用户配置），最多等待 30 秒。
4. **真实 HTTPS 校验**：仅端口在监听不算数，脚本会通过代理完成一次真实 HTTPS 请求，成功后才判定为 `proxy`。
5. **只影响当前命令**：判定为 `proxy` 后，只为当前 shell 命令设置 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`、`NODE_USE_ENV_PROXY` 及 npm 代理变量。
6. **如实失败**：直连和代理都不可用时返回 `fail` 与原因。

## 可用目标

`github`、`codeload`、`npm`、`npmmirror`、`pypi`、`huggingface`。每个目标单独判定：GitHub 需要代理，不代表 npmmirror 也走代理。

## 安装

需要带 `skills` 服务的 DSH（已在 0.3.0-rc.3 上测试）以及 Node.js 18+。在 DSH 的“插件”页面选择从 GitHub 安装，填入：

```
github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

或使用命令行：

```sh
dsh plugin --profile desktop add github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

把 `desktop` 换成你实际使用的 profile 名称。Clash Verge 是可选依赖：没有安装时，插件仍会在直连和已监听的代理之间判断，两者都不可用时报告 `fail`。

## 使用方式

启用后，agent 遇到慢或失败的外网任务时会自动加载 `auto-proxy` 技能。也可以直接运行技能目录下的辅助脚本（`<技能目录>` 指已安装插件的 `skill` 目录）：

```sh
node <技能目录>/proxy-guard.mjs status
node <技能目录>/proxy-guard.mjs decide github
node <技能目录>/proxy-guard.mjs env github --format=ps
node <技能目录>/proxy-guard.mjs run github -- npm view dshmarket version
```

- `status`：查看候选代理端口是否在监听、启动器解析结果，以及当前 shell 中的代理变量。
- `decide <target>`：输出 JSON，关键字段包括 `decision`（`direct` / `proxy` / `fail`）、`direct`、`proxyProbe`、`proxyUrl`、`reason`、`proxyStarted`、`proxyAliveBefore`。
- `env <target>`：输出当前 shell 可直接使用的环境变量片段，`--format` 支持 `ps`、`bash`、`cmd`。
- `run <target> -- <command>`：在判定后的环境中直接执行命令。

在 PowerShell 中手动使用时的示例：

```powershell
$pg = "<技能目录>\proxy-guard.mjs"
$d = & node $pg decide github | ConvertFrom-Json
if ($d.decision -eq 'proxy') {
  $p = $d.proxyUrl
  $env:HTTP_PROXY = $p; $env:HTTPS_PROXY = $p; $env:ALL_PROXY = $p
  $env:NO_PROXY = '127.0.0.1,localhost,::1'
  $env:NODE_USE_ENV_PROXY = '1'
  # 在这里、同一段里执行真正的命令
} elseif ($d.decision -eq 'fail') {
  Write-Output "直连和代理都不可用：$($d.reason)"
}
```

## 配置

默认值位于插件的 `skill/config.json`，包括代理端口候选、Clash Verge 启动器候选、各目标 URL 和超时时间。可在 `$DSH_HOME/auto-proxy/config.json`（未设置 `DSH_HOME` 时为 `~/.dsh/auto-proxy/config.json`）创建覆盖文件，只写需要修改的键：

```json
{
  "launcher": "D:\\Program Files\\Clash Verge\\clash-verge.exe",
  "proxyCandidates": ["http://127.0.0.1:7897", "http://127.0.0.1:7890"]
}
```

也可使用环境变量 `DSH_AUTO_PROXY_LAUNCHER` 指定启动器路径，或用 `DSH_AUTO_PROXY_CONFIG` 指向另一份配置文件。

## 限制与注意事项

- 启动 Clash Verge 依赖该客户端按自身保存的配置恢复混合端口；本插件不会开启 Windows 系统代理或 TUN，不会登录账号、切换节点或修复订阅。
- 端口在监听不等于代理可出网；节点不可用时插件返回 `fail`，不会编造成功。
- 技能只作用于 agent 通过 shell 工具执行的命令。DSH 宿主进程自身发起的插件更新（插件页、市场界面、宿主插件管理工具）继承宿主进程的环境，而不是某次 shell 调用的临时环境；这类场景需要以代理环境变量启动 DSH、开启 Clash Verge 的 TUN 模式，或显式持久化代理配置。
- 本插件不会修改 Windows 系统代理、用户级环境变量或 DSH profile，也不会杀掉或重启用户正在使用的代理进程。
- 同一失败最多判定并重试一次；第二次仍然失败就停止并向用户报告原因。

## 许可证

MIT
