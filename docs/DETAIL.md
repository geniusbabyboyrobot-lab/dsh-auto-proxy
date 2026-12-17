# Auto proxy

Registers the bundled `auto-proxy` skill. When the agent is about to do network work and the direct route is slow or fails, the skill runs a small Node helper that decides whether to go direct, start the locally installed Clash Verge, or report that neither route works.

## What it does

- Tests the target URL directly with a 3.5 second timeout; a response within 1.8 seconds means `direct`.
- If the direct route is slow or fails, checks common local proxy ports (`7897`, `7890`, `10809`).
- If no candidate port is listening, launches the configured proxy client (Clash Verge auto-detected in common install locations, or set in config) and waits up to 30 seconds for a port.
- Verifies the proxy with a real HTTPS request before using it; a listening port alone is not treated as usable.
- When the decision is `proxy`, the agent applies `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY` and npm proxy variables to the current shell command only.
- If direct and proxy both fail, the agent reports the reason instead of claiming the proxy worked.

## Targets

`github`, `codeload`, `npm`, `npmmirror`, `pypi`, `huggingface`.

## Requirements and optional configuration

Requires Node.js 18 or newer and a DSH build that provides the `skills` service. Clash Verge is optional; without it, the skill still decides between direct and an already listening proxy, or reports `fail`.

Defaults are in the plugin's `skill/config.json`. Create `$DSH_HOME/auto-proxy/config.json` to override the launcher path, proxy port candidates, timeouts, or targets. `DSH_AUTO_PROXY_LAUNCHER` can also point at the launcher executable.

## Limits

- Starting the proxy client depends on that client restoring its mixed port from its own saved configuration. The helper does not enable system proxy or TUN, sign in, switch nodes, or repair a subscription.
- A listening port is not proof of connectivity: if the proxy node is unavailable, the helper returns `fail`.
- The skill covers commands the agent runs through its shell tools. Plugin updates started by the DSH host process itself (Plugins UI or a host plugin-manager tool) inherit the host's environment, not a temporary shell environment; use a DSH launch with proxy variables, Clash TUN mode, or explicit persistent proxy configuration for those.
- The helper never changes system proxy settings, user-level environment variables, or profile configuration.
