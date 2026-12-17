#!/usr/bin/env node
// proxy-guard.mjs — decide whether a network task should go direct or through
// a local HTTP proxy, starting the configured proxy client when appropriate.
//
// Commands:
//   status
//   decide [target] [--no-start] [--slow-ms=N]
//   env    [target] [--no-start] [--format=ps|bash|cmd]
//   run    [target] -- <command...>
//
// Targets come from config.json (github, codeload, npm, npmmirror, pypi, huggingface).

import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_CONFIG_PATH = path.join(__dirname, 'config.json');

function expandEnv(value) {
  return String(value).replace(/%([^%]+)%/g, (_, key) => process.env[key] || '');
}

function detectLauncher(merged) {
  const envPath = process.env.DSH_AUTO_PROXY_LAUNCHER;
  if (envPath && fs.existsSync(envPath)) return { path: envPath, source: 'DSH_AUTO_PROXY_LAUNCHER' };
  if (merged.launcher && merged.launcher !== 'auto' && fs.existsSync(expandedOrRaw(merged.launcher))) {
    return { path: expandedOrRaw(merged.launcher), source: 'config launcher' };
  }
  const candidates = [];
  for (const candidate of merged.launcherCandidates || []) candidates.push(expandEnv(candidate));
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || '';
    const pf86 = process.env['ProgramFiles(x86)'] || '';
    candidates.push(
      path.join(local, 'Programs', 'clash-verge', 'Clash Verge.exe'),
      path.join(local, 'Programs', 'clash-verge', 'clash-verge.exe'),
      path.join(pf, 'Clash Verge', 'Clash Verge.exe'),
      path.join(pf86, 'Clash Verge', 'Clash Verge.exe'),
      path.join(local, 'Programs', 'Clash for Windows', 'Clash for Windows.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Clash Verge.app/Contents/MacOS/clash-verge',
      path.join(os.homedir(), 'Applications', 'Clash Verge.app', 'Contents', 'MacOS', 'clash-verge'),
    );
  } else {
    candidates.push('/usr/bin/clash-verge', '/usr/local/bin/clash-verge', '/opt/clash-verge/clash-verge');
  }
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return { path: candidate, source: 'auto-detected' };
    } catch {}
  }
  return { path: null, source: 'not found' };
}

function expandedOrRaw(value) {
  return expandEnv(value);
}

function loadConfig() {
  const defaults = JSON.parse(fs.readFileSync(PACKAGE_CONFIG_PATH, 'utf8'));
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const overridePath = process.env.DSH_AUTO_PROXY_CONFIG || path.join(home, 'auto-proxy', 'config.json');
  let override = {};
  let overrideError = null;
  try {
    if (fs.existsSync(overridePath)) override = JSON.parse(fs.readFileSync(overridePath, 'utf8'));
  } catch (error) {
    overrideError = error.message;
  }
  const merged = {
    ...defaults,
    ...override,
    targets: { ...(defaults.targets || {}), ...(override.targets || {}) },
  };
  if (!Array.isArray(merged.proxyCandidates) || merged.proxyCandidates.length === 0) {
    merged.proxyCandidates = defaults.proxyCandidates;
  }
  if (override.launcher && override.launcher !== 'auto') {
    const expanded = expandedOrRaw(override.launcher);
    if (fs.existsSync(expanded)) {
      merged.launcher = expanded;
      merged.launcherSource = 'override config';
    } else {
      const resolved = detectLauncher({ ...merged, launcher: override.launcher });
      merged.launcher = resolved.path;
      merged.launcherSource = resolved.source;
    }
  } else {
    const resolved = detectLauncher(merged);
    merged.launcher = resolved.path;
    merged.launcherSource = resolved.source;
  }
  merged.configPaths = {
    packageConfig: PACKAGE_CONFIG_PATH,
    overrideConfig: overridePath,
    overrideLoaded: Object.keys(override).length > 0,
    overrideError,
  };
  return merged;
}

const config = loadConfig();
const TARGETS = config.targets || {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tcpAlive(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const sock = net.connect({ host, port });
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function probeDirect(url, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    let req;
    let timer;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { req?.destroy(); } catch {}
      resolve({ ms: Math.round(performance.now() - started), ...r });
    };
    try {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      req = mod.request(
        u,
        {
          method: 'GET',
          timeout: timeoutMs,
          headers: {
            'User-Agent': 'proxy-guard/1.0',
            'Accept': '*/*',
            'Connection': 'close',
          },
        },
        (res) => {
          res.resume();
          done({ ok: true, status: res.statusCode });
        },
      );
      req.on('timeout', () => {
        done({ ok: false, error: 'timeout' });
        req.destroy();
      });
      req.on('error', (e) => done({ ok: false, error: e.code || e.message }));
      timer = setTimeout(() => {
        done({ ok: false, error: 'timeout' });
        req.destroy();
      }, timeoutMs + 500);
      req.end();
    } catch (e) {
      done({ ok: false, error: e.message });
    }
  });
}

function probeViaProxy(proxyUrl, targetUrl, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    let req;
    let tunnel;
    let timer;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tunnel?.destroy(); } catch {}
      try { req?.destroy(); } catch {}
      resolve({ ms: Math.round(performance.now() - started), ...r });
    };
    let proxy;
    let target;
    let targetPort;
    try {
      proxy = new URL(proxyUrl);
      target = new URL(targetUrl);
      targetPort = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    } catch (e) {
      return done({ ok: false, error: 'bad url: ' + e.message });
    }
    const headers = { Host: `${target.hostname}:${targetPort}` };
    if (proxy.username) {
      headers['Proxy-Authorization'] =
        'Basic ' +
        Buffer.from(
          decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password),
        ).toString('base64');
    }
    req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return done({ ok: false, error: `CONNECT HTTP ${res.statusCode}` });
      }
      const sendHttp = (s) => {
        const lines = [
          `GET ${target.pathname || '/'}${target.search || ''} HTTP/1.1`,
          `Host: ${target.host}`,
          'User-Agent: proxy-guard/1.0',
          'Accept: */*',
          'Connection: close',
          '',
          '',
        ].join('\r\n');
        let buf = '';
        s.on('data', (chunk) => {
          buf += chunk.toString('latin1');
          const idx = buf.indexOf('\r\n');
          if (idx !== -1) {
            const line = buf.slice(0, idx);
            const m = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})/.exec(line);
            if (m) done({ ok: true, status: Number(m[1]), proxy: proxyUrl });
            else done({ ok: false, error: 'bad HTTP response' });
          }
        });
        s.on('error', (e) => done({ ok: false, error: e.code || e.message }));
        s.on('close', () => done({ ok: false, error: 'closed before response' }));
        s.write(lines);
      };
      if (target.protocol === 'https:') {
        tunnel = tls.connect(
          {
            socket,
            servername: target.hostname,
            ALPNProtocols: ['http/1.1'],
          },
          () => sendHttp(tunnel),
        );
        tunnel.on('error', (e) => done({ ok: false, error: e.code || e.message }));
        tunnel.on('close', () => done({ ok: false, error: 'tls closed before response' }));
      } else {
        tunnel = socket;
        sendHttp(socket);
      }
    });
    req.on('timeout', () => {
      done({ ok: false, error: 'proxy timeout' });
      req.destroy();
    });
    req.on('error', (e) => done({ ok: false, error: e.code || e.message }));
    timer = setTimeout(() => {
      done({ ok: false, error: 'timeout' });
      req.destroy();
    }, timeoutMs + 500);
    req.end();
  });
}

function isLauncherRunning() {
  try {
    if (!config.launcher) return false;
    const name = path.basename(config.launcher);
    const out =
      spawnSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
      }).stdout || '';
    return out.toLowerCase().includes(name.toLowerCase());
  } catch {
    return false;
  }
}

async function findAliveProxy() {
  for (const candidate of config.proxyCandidates || []) {
    try {
      const u = new URL(candidate);
      if (await tcpAlive(u.hostname, Number(u.port) || 80, config.tcpTimeoutMs || 600)) {
        return candidate;
      }
    } catch {}
  }
  return null;
}

async function ensureProxy(targetName, options = {}) {
  const url = TARGETS[targetName];
  if (!url) throw new Error(`unknown target '${targetName}'. known: ${Object.keys(TARGETS).join(', ')}`);
  const slowMs = options.slowMs ?? config.slowMs ?? 1800;
  const skipDirect = options.viaProxy === true;
  const direct = skipDirect
    ? { ok: false, error: 'skipped by --via-proxy', ms: 0 }
    : await probeDirect(url, config.directTimeoutMs ?? 3500);
  const result = {
    target: targetName,
    url,
    direct,
    slowMs,
    proxyAliveBefore: null,
    proxyStarted: false,
    launcherRunning: null,
    proxyCandidate: null,
    proxyProbe: null,
    decision: 'direct',
    proxyUrl: null,
    reason: '',
  };
  if (!skipDirect && direct.ok && direct.ms <= slowMs) {
    result.reason = `direct reachable in ${direct.ms}ms`;
    return result;
  }

  let aliveUrl = await findAliveProxy();
  result.proxyAliveBefore = !!aliveUrl;

  if (!aliveUrl && options.start !== false) {
    if (!config.launcher || !fs.existsSync(config.launcher)) {
      result.reason = 'proxy not listening and launcher is missing';
    } else {
      result.launcherRunning = isLauncherRunning();
      if (!result.launcherRunning) {
        try {
          const child = spawn(config.launcher, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.unref();
          result.proxyStarted = true;
        } catch (e) {
          result.launcherError = e.message;
        }
      }
      const deadline = Date.now() + (config.startWaitMs ?? 30000);
      while (Date.now() < deadline) {
        await sleep(400);
        aliveUrl = await findAliveProxy();
        if (aliveUrl) break;
      }
    }
  }

  result.proxyCandidate = aliveUrl;
  if (!aliveUrl) {
    if (!result.reason) result.reason = 'no local proxy is listening';
    if (direct.ok) {
      result.decision = 'direct';
      result.reason += `; direct slow but usable (${direct.ms}ms)`;
    } else {
      result.decision = 'fail';
      result.reason += `; direct failed (${direct.error})`;
    }
    return result;
  }

  const proxyProbe = await probeViaProxy(
    aliveUrl,
    url,
    options.proxyTimeoutMs ?? config.proxyTimeoutMs ?? 4500,
  );
  result.proxyProbe = proxyProbe;
  if (proxyProbe.ok) {
    if (skipDirect || !direct.ok) {
      result.decision = 'proxy';
      result.proxyUrl = aliveUrl;
      result.reason = skipDirect
        ? `forced proxy probe reached ${url} in ${proxyProbe.ms}ms`
        : `direct failed (${direct.error}); proxy reached ${url} in ${proxyProbe.ms}ms`;
      return result;
    }
    if (proxyProbe.ms + 100 < direct.ms) {
      result.decision = 'proxy';
      result.proxyUrl = aliveUrl;
      result.reason = `direct slow (${direct.ms}ms); proxy faster (${proxyProbe.ms}ms)`;
      return result;
    }
  }
  if (direct.ok) {
    result.decision = 'direct';
    result.reason = `direct usable (${direct.ms}ms); proxy not faster or not passing traffic (${proxyProbe.error || proxyProbe.ms + 'ms'})`;
  } else {
    result.decision = 'fail';
    result.reason = skipDirect
      ? `forced proxy probe failed (${proxyProbe.error || proxyProbe.ms + 'ms'})`
      : `direct failed (${direct.error}) and proxy probe failed (${proxyProbe.error || proxyProbe.ms + 'ms'})`;
  }
  return result;
}

function envFor(proxyUrl) {
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    ALL_PROXY: proxyUrl,
    all_proxy: proxyUrl,
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
    NODE_USE_ENV_PROXY: '1',
    npm_config_proxy: proxyUrl,
    npm_config_https_proxy: proxyUrl,
  };
}

function parseOptions(args) {
  const opts = {
    target: null,
    start: true,
    slowMs: null,
    format: 'ps',
    proxyTimeoutMs: null,
    viaProxy: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-start') opts.start = false;
    else if (a.startsWith('--slow-ms=')) opts.slowMs = Number(a.slice(10));
    else if (a === '--slow-ms') opts.slowMs = Number(args[++i]);
    else if (a.startsWith('--format=')) opts.format = a.slice(9);
    else if (a === '--format') opts.format = args[++i];
    else if (a.startsWith('--proxy-timeout=')) opts.proxyTimeoutMs = Number(a.slice(16));
    else if (a === '--via-proxy') opts.viaProxy = true;
    else if (!a.startsWith('--') && !opts.target) opts.target = a;
  }
  return opts;
}

function psSnippet(proxyUrl) {
  const env = envFor(proxyUrl);
  const parts = [];
  for (const [k, v] of Object.entries(env)) {
    parts.push(`$env:${k}='${v.replace(/'/g, "''")}'`);
  }
  return parts.join('; ');
}

function bashSnippet(proxyUrl) {
  const env = envFor(proxyUrl);
  return 'export ' + Object.entries(env).map(([k, v]) => `${k}='${v}'`).join(' ');
}

function cmdSnippet(proxyUrl) {
  const env = envFor(proxyUrl);
  return Object.entries(env).map(([k, v]) => `set "${k}=${v}"`).join('\r\n');
}

async function main() {
  const raw = process.argv.slice(2);
  const cmd = raw.shift();

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(
      [
        'proxy-guard — decide whether to use a local HTTP proxy',
        '',
        'Usage:',
        '  node proxy-guard.mjs status',
        '  node proxy-guard.mjs decide [target] [--no-start] [--slow-ms=N]',
        '  node proxy-guard.mjs env    [target] [--no-start] [--format=ps|bash|cmd]',
        '  node proxy-guard.mjs run    [target] -- <command...>',
        '',
        'Targets: ' + Object.keys(TARGETS).join(', '),
        '',
        'Exit codes: 0 = a usable route was found, 1 = direct and proxy both failed, 2 = usage error.',
      ].join('\n'),
    );
    return 0;
  }

  if (cmd === 'status') {
    const candidates = [];
    for (const c of config.proxyCandidates || []) {
      let alive = false;
      try {
        const u = new URL(c);
        alive = await tcpAlive(u.hostname, Number(u.port) || 80, config.tcpTimeoutMs || 600);
      } catch {}
      candidates.push({ url: c, listening: alive });
    }
    const env = {};
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY']) {
      env[k] = process.env[k] ?? process.env[k.toLowerCase()] ?? null;
    }
    console.log(
      JSON.stringify(
        {
          cwd: process.cwd(),
          configPath: PACKAGE_CONFIG_PATH,
          configPaths: config.configPaths,
          proxyCandidates: candidates,
          launcher: config.launcher,
          launcherSource: config.launcherSource,
          launcherExists: !!config.launcher && fs.existsSync(config.launcher),
          launcherRunning: isLauncherRunning(),
          envProxy: env,
          targets: TARGETS,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (cmd === 'decide') {
    const opts = parseOptions(raw);
    const target = opts.target || config.defaultTarget || 'github';
    try {
      const res = await ensureProxy(target, opts);
      console.log(JSON.stringify(res, null, 2));
      return res.decision === 'fail' ? 1 : 0;
    } catch (e) {
      console.log(JSON.stringify({ decision: 'fail', error: e.message }, null, 2));
      return 2;
    }
  }

  if (cmd === 'env') {
    const opts = parseOptions(raw);
    const target = opts.target || config.defaultTarget || 'github';
    const res = await ensureProxy(target, opts);
    if (res.decision !== 'proxy') {
      console.error(`[proxy-guard] not using proxy: ${res.reason}`);
      return res.decision === 'fail' ? 1 : 0;
    }
    const format = (opts.format || 'ps').toLowerCase();
    if (format === 'bash') console.log(bashSnippet(res.proxyUrl));
    else if (format === 'cmd') console.log(cmdSnippet(res.proxyUrl));
    else if (format === 'json') console.log(JSON.stringify({ proxyUrl: res.proxyUrl, env: envFor(res.proxyUrl) }));
    else console.log(psSnippet(res.proxyUrl));
    return 0;
  }

  if (cmd === 'run') {
    const sep = raw.indexOf('--');
    const optArgs = sep === -1 ? raw : raw.slice(0, sep);
    const commandArgs = sep === -1 ? [] : raw.slice(sep + 1);
    if (commandArgs.length === 0) {
      console.error('usage: proxy-guard.mjs run [target] -- <command...>');
      return 2;
    }
    const opts = parseOptions(optArgs);
    const target = opts.target || config.defaultTarget || 'github';
    const res = await ensureProxy(target, opts);
    console.error(`[proxy-guard] decision=${res.decision} target=${target} reason=${res.reason}`);
    let env = { ...process.env };
    if (res.decision === 'proxy') env = { ...env, ...envFor(res.proxyUrl) };
    if (res.decision === 'fail') return 1;
    const quote = (a) => (/[\s"&|<>^()%]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
    const line = commandArgs.map(quote).join(' ');
    const r = spawnSync(line, { env, stdio: 'inherit', shell: true });
    return r.status ?? 1;
  }

  console.error(`unknown command: ${cmd}`);
  return 2;
}

process.exitCode = await main();
