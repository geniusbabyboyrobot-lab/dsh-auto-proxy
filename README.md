# dsh-auto-proxy

A DeepSeek Harness (DSH) plugin that registers the bundled `auto-proxy` skill. The skill lets the agent decide whether a network-bound shell command should go direct or use a local HTTP proxy, start Clash Verge when needed, and apply proxy environment variables to that command only.

一个 DeepSeek Harness 插件：注册 `auto-proxy` 技能，让 agent 在处理外网任务时自己判断直连还是走本机代理，必要时启动 Clash Verge，并且只给当前命令注入代理环境变量。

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
