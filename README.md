# dsh-auto-proxy

A DeepSeek Harness (DSH) plugin that registers the bundled `auto-proxy` skill. The skill lets the agent decide whether a network-bound shell command should go direct or use a local HTTP proxy, start Clash Verge when needed, and apply proxy environment variables to that command only.

一个 DeepSeek Harness 插件：注册 `auto-proxy` 技能，让 agent 在处理外网任务时自己判断直连还是走本机代理，必要时启动 Clash Verge，并且只给当前命令注入代理环境变量。

## 中文说明

`dsh-auto-proxy` 是一个面向 DeepSeek Harness（DSH）的代理辅助插件。它不会全局接管系统网络，而是注册一个名为 `auto-proxy` 的技能，把“这条命令该直连还是走代理”的判断交给 agent：先用短超时探测目标站点，直连够快就走直连；直连慢或失败时检查本机常用代理端口，必要时启动已安装的 Clash Verge，并用一次真实的 HTTPS 请求确认代理确实可用，然后只给当前这一条命令注入代理环境变量。

### 适合什么场景

- agent 通过 shell 访问 GitHub、codeload、npm、npmmirror、PyPI、Hugging Face 时下载慢、超时或报连接错误；
- 更新 DSH 插件、拉取依赖、`git clone`、`npm/pnpm/pip install` 等命令需要临时走本机代理；
- 用户直接说“自动开代理”“帮我用代理试试”。

纯本地读写、本地构建等不联网的任务不会触发该技能。

### 工作流程

1. **直连优先**：对目标地址发起直连请求，超时 3.5 秒；1.8 秒内得到响应即判定 `direct`，不添加任何代理变量。
2. **按需检查本机代理**：直连慢或失败时，依次检查 `127.0.0.1:7897`、`7890`、`10809` 是否有端口在监听。
3. **必要时启动 Clash Verge**：没有候选端口监听时，按配置的启动器路径（自动探测常见安装位置，或由用户指定）尝试启动一次，并最多等待 30 秒。
4. **先验证再使用**：端口在监听还不够；脚本会通过该代理完成一次真实的 HTTPS 请求，成功才判定 `proxy`。
5. **仅影响当前命令**：判定为 `proxy` 后，只在该命令所在的 shell 进程中设置 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`、`NODE_USE_ENV_PROXY` 及 npm 代理变量；不写系统代理、不改用户环境变量、不修改 DSH 配置。
6. **如实报告失败**：直连和代理都不可用时返回 `fail` 和原因，不会谎称代理已经生效。

### 安装

需要提供 `skills` 服务的 DSH（已在 0.3.0-rc.3 上测试）以及 Node.js 18+。

在 DSH 的“插件”页面选择从 GitHub 安装：

```
github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

或使用命令行（把 `desktop` 换成你实际使用的 profile）：

```sh
dsh plugin --profile desktop add github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

Clash Verge 不是必需的：不安装它时，插件仍会在直连和已经监听的代理之间做判断，两者都不可用时如实报告 `fail`。

### 使用方式

启用后，agent 面对慢或失败的外网任务时会加载 `auto-proxy` 技能。也可以直接运行技能目录下的辅助脚本：

```sh
node skill/proxy-guard.mjs status
node skill/proxy-guard.mjs decide github
node skill/proxy-guard.mjs env github --format=ps
node skill/proxy-guard.mjs run github -- npm view dshmarket version
```

- `status`：查看候选代理端口是否在监听、启动器解析结果、当前 shell 里的代理变量。
- `decide <target>`：输出 JSON，关键字段有 `decision`（`direct` / `proxy` / `fail`）、`proxyUrl`、`reason`、`proxyStarted`、`proxyProbe`。
- `env <target>`：输出当前 shell 可直接使用的环境变量片段，`--format` 支持 `ps`、`bash`、`cmd`。
- `run <target> -- <command>`：在判定后的环境里直接执行命令。

可用目标：`github`、`codeload`、`npm`、`npmmirror`、`pypi`、`huggingface`。

### 配置

默认值位于 `skill/config.json`。可在 `$DSH_HOME/auto-proxy/config.json`（未设置 `DSH_HOME` 时为 `~/.dsh/auto-proxy/config.json`）创建覆盖文件，只写需要改的键：

```json
{
  "launcher": "D:\\Program Files\\Clash Verge\\clash-verge.exe",
  "proxyCandidates": ["http://127.0.0.1:7897", "http://127.0.0.1:7890"]
}
```

也可以用环境变量 `DSH_AUTO_PROXY_LAUNCHER` 指定启动器，用 `DSH_AUTO_PROXY_CONFIG` 指向另一份配置文件。

### 限制与说明

- 启动 Clash Verge 依赖它按自身已保存的配置恢复混合端口；本插件不会开启系统代理或 TUN、不会登录账号、不会切换节点或修复订阅。
- 端口在监听不等于代理可用；节点不可用时返回 `fail`。
- 该技能只作用于 agent 通过 shell 工具执行的命令。DSH 宿主进程自己发起的插件更新（插件页、市场界面、宿主插件管理工具）继承的是宿主环境变量，不受临时 shell 环境变量影响；这类场景需要以代理环境变量启动 DSH、开启 Clash Verge 的 TUN 模式，或显式持久化代理配置。
- 本插件不会修改 Windows 系统代理、用户级环境变量或 DSH profile。

更完整的中文功能与安装说明见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

## Features

- **Direct first** — probes the target URL directly with a 3.5 s timeout; a reply within 1.8 s means `direct` and no proxy variables are added.
- **Start when needed** — if direct is slow/failed, checks common local proxy ports (`7897`, `7890`, `10809`); if none is listening, launches the configured Clash Verge executable and waits up to 30 s for a port.
- **Verify before use** — a listening port is not enough: the helper completes a real HTTPS request through the proxy and only then returns `decision: "proxy"`.
- **Current command only** — `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY` and npm proxy variables are set for the current shell invocation, not system-wide.
- **Honest failure** — if direct and proxy both fail, the helper returns `decision: "fail"` with the reason instead of claiming the proxy works.
- **Per-target decisions** — `github`, `codeload`, `npm`, `npmmirror`, `pypi`, `huggingface`.

## Install

Requires DSH with the `skills` service (tested on DSH `0.3.0-rc.3`) and Node.js 18+.

From the DSH Plugins page, add the plugin by its GitHub source:

```
github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

or, for example with the CLI:

```sh
dsh plugin --profile web add github:geniusbabyboyrobot-lab/dsh-auto-proxy
```

Clash Verge is optional. Without it the plugin still decides between direct and an already listening proxy, or reports `fail`.

## Usage

Once enabled, the bundled `auto-proxy` skill is offered to agents when they see a slow or failing network task. The helper can also be run directly from the installed skill directory (shown at the top of the loaded skill as its base directory):

```sh
node skill/proxy-guard.mjs status
node skill/proxy-guard.mjs decide github
node skill/proxy-guard.mjs env github --format=ps
node skill/proxy-guard.mjs run github -- npm view dshmarket version
```

`decide` returns JSON. Useful fields: `decision` (`direct` / `proxy` / `fail`), `direct`, `proxyProbe`, `proxyUrl`, `reason`, `proxyStarted`, `proxyAliveBefore`.

## Configuration

Defaults live in `skill/config.json`. Override selected keys by creating `$DSH_HOME/auto-proxy/config.json` (or `~/.dsh/auto-proxy/config.json` when `DSH_HOME` is unset):

```json
{
  "launcher": "D:\\Program Files\\Clash Verge\\clash-verge.exe",
  "proxyCandidates": ["http://127.0.0.1:7897", "http://127.0.0.1:7890"]
}
```

`DSH_AUTO_PROXY_LAUNCHER` can also point at the proxy launcher executable; `DSH_AUTO_PROXY_CONFIG` can point at another config file. Auto-detection covers common Clash Verge install locations on Windows, macOS and Linux, plus the `%LOCALAPPDATA%\Programs\clash-verge` default on Windows.

## How the decision works

1. Measure a direct GET to the target URL (3.5 s timeout). If it succeeds in 1.8 s or less, return `direct`.
2. Otherwise look for an already listening port from `proxyCandidates`.
3. If none listens and a launcher is available, start it (detached) once and poll for up to `startWaitMs` (30 s).
4. Probe the target through the candidate proxy (HTTP CONNECT, TLS, HTTP status).
5. Use the proxy only if the probe succeeds, the direct route failed or was slow, and the proxy is faster (or direct failed).
6. Otherwise stay direct when direct is usable, or return `fail` with both errors.

## Limits

- Starting Clash Verge relies on that client restoring its mixed port from its own saved configuration. The helper does not enable the Windows system proxy or TUN, sign in, switch nodes, or fix a subscription.
- A proxy whose node is down is reported as `fail`; auto-start cannot repair the upstream.
- The skill applies only to shell commands run by the agent. Plugin updates triggered inside the DSH host process (Plugins page, market UI, or a host plugin-manager tool) inherit the host process environment rather than a temporary shell environment. For those, launch DSH with proxy variables, enable Clash TUN mode, or explicitly persist proxy configuration.
- The helper never edits the Windows system proxy, user-level environment variables, or the DSH profile.

## Development

```sh
npm run check
```

`npm run check` runs Node syntax checks on `index.js` and `skill/proxy-guard.mjs`, then exercises `apply()` with a stub skill registry and verifies the resolved skill resource directory.

## License

MIT
