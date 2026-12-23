'use strict';

// Regions known to be restricted for Google Antigravity / Gemini AI services
const RESTRICTED_AGY_REGIONS = new Set(['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'CU', 'SY']);

const DATACENTER_HINTS =
  /\b(amazon|aws|google cloud|gcp|microsoft|azure|digitalocean|linode|akamai|vultr|hetzner|ovh|choopa|oracle|alibaba|aliyun|tencent|cloudflare|fastly|m247|datacamp|contabo|leaseweb|quadranet|psychz|sharktech|zenlayer|xtom|bandwagon|it7|racknerd|hostwinds|fly\.io|render|vercel|railway)\b/i;

function createTimeoutSignal(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function fetchJsonWithTimeout(netFetch, url, timeoutMs = 6000) {
  const { signal, clear } = createTimeoutSignal(timeoutMs);
  const start = Date.now();
  try {
    const res = await netFetch(url, {
      method: 'GET',
      signal,
      headers: {
        'User-Agent': 'GeminiDeskPet-NetworkDoctor/1.0',
        Accept: 'application/json',
      },
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, latencyMs, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      error: err && err.name === 'AbortError' ? '超时' : err && err.message ? err.message : '连接失败',
      data: null,
    };
  } finally {
    clear();
  }
}

async function probeEndpoint(netFetch, label, url, timeoutMs = 5500) {
  const { signal, clear } = createTimeoutSignal(timeoutMs);
  const start = Date.now();
  try {
    const res = await netFetch(url, {
      method: 'GET',
      signal,
      headers: { 'User-Agent': 'GeminiDeskPet-NetworkDoctor/1.0' },
    });
    const latencyMs = Date.now() - start;
    // 200/204/401/404 prove endpoint reachability. 403 and 451 are access/geo denials,
    // so do not report those as healthy probes even though the TLS endpoint answered.
    const accessBlocked = res.status === 403 || res.status === 451;
    return {
      label,
      url,
      ok: res.status > 0 && !accessBlocked,
      status: res.status,
      latencyMs,
      note: accessBlocked ? `访问受限 (${res.status})` : `${latencyMs}ms`,
    };
  } catch (err) {
    return {
      label,
      url,
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      note: err && err.name === 'AbortError' ? '连接超时' : '无法连通',
    };
  } finally {
    clear();
  }
}

async function lookupExitIpInfo(netFetch) {
  // Always use HTTPS for exit-IP queries so the user's public IP and lookup metadata
  // are not exposed to plaintext interception by a proxy or the local network.
  const primary = await fetchJsonWithTimeout(netFetch, 'https://ipwho.is/', 5500);
  if (primary.ok && primary.data && primary.data.success !== false && primary.data.ip) {
    const d = primary.data;
    const isp = String((d.connection && (d.connection.isp || d.connection.org)) || '');
    const rawAsn = String((d.connection && d.connection.asn) || '');
    const asn = rawAsn ? (/^AS/i.test(rawAsn) ? rawAsn : `AS${rawAsn}`) : '';
    const security = d.security && typeof d.security === 'object' ? d.security : {};
    return {
      ip: String(d.ip || ''),
      countryCode: String(d.country_code || '').toUpperCase(),
      country: String(d.country || ''),
      city: String(d.city || d.region || ''),
      isp,
      asn,
      isHosting: Boolean(security.hosting) || DATACENTER_HINTS.test(`${isp} ${asn}`),
      isProxy: Boolean(security.proxy || security.vpn || security.tor || security.anonymous),
      isMobile: Boolean(security.mobile),
      source: 'ipwho.is',
    };
  }

  const fallback = await fetchJsonWithTimeout(netFetch, 'https://ipapi.co/json/', 5500);
  if (fallback.ok && fallback.data && fallback.data.ip) {
    const d = fallback.data;
    const isp = String(d.org || '');
    const asn = String(d.asn || '');
    return {
      ip: String(d.ip || ''),
      countryCode: String(d.country_code || '').toUpperCase(),
      country: String(d.country_name || ''),
      city: String(d.city || d.region || ''),
      isp,
      asn,
      isHosting: DATACENTER_HINTS.test(`${isp} ${asn}`),
      isProxy: false,
      isMobile: false,
      source: 'ipapi.co',
    };
  }

  return null;
}

function evaluateIpPurity(ipInfo) {
  if (!ipInfo) {
    return {
      level: 'unknown',
      label: '无法识别出口 IP',
      typeLabel: '未知',
      score: 0,
    };
  }
  const dcByOrg = DATACENTER_HINTS.test(`${ipInfo.isp} ${ipInfo.asn}`);
  const isHosting = ipInfo.isHosting || dcByOrg;
  if (ipInfo.isProxy) {
    return {
      level: 'poor',
      label: '高风险 (公开代理/VPN 标记)',
      typeLabel: '代理/VPN',
      score: 35,
    };
  }
  if (isHosting) {
    return {
      level: 'warn',
      label: '一般 (机房/云主机 IP，易触发风控)',
      typeLabel: '数据中心/机房',
      score: 68,
    };
  }
  if (ipInfo.isMobile) {
    return {
      level: 'good',
      label: '优质纯净 (移动蜂窝网络)',
      typeLabel: '移动网络',
      score: 94,
    };
  }
  return {
    level: 'good',
    label: '优质纯净 (住宅/原生家宽)',
    typeLabel: '住宅/原生',
    score: 96,
  };
}

async function runNetworkDiagnostics(netFetch) {
  const checkedAtMs = Date.now();
  const [ipInfo, googleAuth, geminiApi, openaiApi, deepseekApi] = await Promise.all([
    lookupExitIpInfo(netFetch),
    probeEndpoint(netFetch, 'Google 认证', 'https://accounts.google.com/generate_204'),
    probeEndpoint(netFetch, 'Antigravity / Gemini', 'https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta'),
    probeEndpoint(netFetch, 'OpenAI / ChatGPT', 'https://api.openai.com/v1/models'),
    probeEndpoint(netFetch, 'DeepSeek', 'https://api.deepseek.com/'),
  ]);

  const purity = evaluateIpPurity(ipInfo);
  const countryCode = ipInfo ? ipInfo.countryCode : '';
  const regionAllowed = Boolean(countryCode) && !RESTRICTED_AGY_REGIONS.has(countryCode);
  const googleReachable = googleAuth.ok && geminiApi.ok;

  let agyVerdictLevel = 'good';
  let agyVerdictText = '完全符合反重力连接要求';
  if (!googleReachable) {
    agyVerdictLevel = 'poor';
    agyVerdictText = '无法连通 Google / 反重力节点（请检查代理或 TUN）';
  } else if (countryCode && !regionAllowed) {
    agyVerdictLevel = 'poor';
    agyVerdictText = `出口地区受限 (${countryCode})，反重力/Gemini 不支持此地区`;
  } else if (purity.level === 'poor') {
    agyVerdictLevel = 'warn';
    agyVerdictText = `可连通反重力 (${countryCode || '?'})，但 IP 被标记为高风险代理`;
  } else if (purity.level === 'warn') {
    agyVerdictLevel = 'warn';
    agyVerdictText = `符合反重力连通 (${countryCode || '?'})，机房 IP 建议保持固定节点`;
  } else if (!countryCode) {
    agyVerdictLevel = 'warn';
    agyVerdictText = 'Google 端点可达，但未能查询出口归属地';
  } else {
    agyVerdictLevel = 'good';
    agyVerdictText = `完全符合反重力连接要求 (${countryCode} · ${geminiApi.latencyMs}ms)`;
  }

  return {
    checkedAtMs,
    ipInfo,
    purity,
    regionAllowed,
    agyVerdictLevel,
    agyVerdictText,
    endpoints: [geminiApi, googleAuth, openaiApi, deepseekApi],
  };
}

module.exports = {
  evaluateIpPurity,
  lookupExitIpInfo,
  probeEndpoint,
  runNetworkDiagnostics,
};
