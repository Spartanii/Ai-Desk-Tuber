// ==UserScript==
// @name         GeminiDeskPet AI Web Quota & State Reporter
// @namespace    http://127.0.0.1:17643/
// @version      1.1.0
// @description  将 ChatGPT / DeepSeek / Gemini 网页端的对话状态与次数同步到本地桌宠水瓶
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://chat.deepseek.com/*
// @match        https://gemini.google.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const BASE_URL = 'http://127.0.0.1:17643';
  // 新版桌宠启动后会生成随机令牌（仅本机可读）。首次安装或更换令牌后，
  // 将 %USERPROFILE%\.gemini-desk-pet\ai-monitor-token 的内容粘贴到下一行引号中。
  const API_TOKEN = '';
  let warnedInvalidToken = false;

  function detectRule(url, method) {
    if (String(method || 'GET').toUpperCase() !== 'POST') return null;
    const host = location.hostname;
    const u = String(url || '');

    if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) {
      if (u.includes('/backend-api/conversation') || u.includes('/backend-api/f/conversation')) {
        return { modelName: 'chatgpt', detail: 'ChatGPT 网页思考中…' };
      }
    } else if (host.includes('deepseek.com')) {
      if (u.includes('/api/v0/chat/completion')) {
        return { modelName: 'deepseek', detail: 'DeepSeek 深度思考中…' };
      }
    } else if (host.includes('gemini.google.com')) {
      if (u.includes('StreamGenerate')) {
        return { modelName: 'agy_gemini', detail: 'Gemini 网页思考中…' };
      }
    }
    return null;
  }

  function postPet(path, payload) {
    const token = API_TOKEN.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(token)) return;
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: `${BASE_URL}${path}`,
        anonymous: true,
        headers: {
          'Content-Type': 'application/json',
          'X-Pet-Monitor-Token': token,
        },
        data: JSON.stringify(payload),
        timeout: 1500,
        onload: (response) => {
          if ((response.status === 401 || response.status === 403) && !warnedInvalidToken) {
            warnedInvalidToken = true;
            console.warn('[GeminiDeskPet] 本地接口令牌无效或已更换，请更新脚本顶部的 API_TOKEN。');
          }
        },
      });
    } catch {
      // 桌宠未启动时静默忽略
    }
  }

  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = init?.method || (typeof input === 'object' ? input?.method : 'GET');
    const rule = detectRule(url, method);

    if (!rule) {
      return origFetch.apply(this, arguments);
    }

    postPet('/event', {
      source: 'other',
      event: 'PreInvocation',
      modelName: rule.modelName,
      detail: rule.detail,
    });

    try {
      const response = await origFetch.apply(this, arguments);
      if (!response.ok) {
        postPet('/event', {
          source: 'other',
          event: response.status === 429 ? 'RateLimit' : 'Error',
          modelName: rule.modelName,
        });
        return response;
      }

      if (response.body) {
        const cloned = response.clone();
        const reader = cloned.body.getReader();
        (async () => {
          try {
            while (true) {
              const { done } = await reader.read();
              if (done) break;
            }
          } catch {
            // ignore stream abort
          } finally {
            postPet('/event', {
              source: 'other',
              event: 'Stop',
              modelName: rule.modelName,
            });
          }
        })();
      }
      return response;
    } catch (err) {
      postPet('/event', {
        source: 'other',
        event: 'Error',
        modelName: rule.modelName,
      });
      throw err;
    }
  };
})();
