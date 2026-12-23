安装与替换步骤（3 步完成）：

1. 解压覆盖：
   将压缩包内的 electron/ 和 scripts/ 文件夹直接解压覆盖到：
   D:\AIDeskTuber\langcore-live2d-studio\

2. 安装浏览器油猴脚本（用于同步 ChatGPT / DeepSeek / Gemini 网页端）：
   在浏览器安装 Tampermonkey（篡改猴），新建脚本，将 scripts/ai-web-quota-reporter.user.js 的全部内容粘贴保存即可。
   新版接口要求令牌：桌宠启动后，打开 %USERPROFILE%\.gemini-desk-pet\ai-monitor-token 复制整行令牌，
   替换脚本顶部 const API_TOKEN = ''; 中的空字符串。已有旧脚本请重新复制新版脚本后再填写。
   CLI hooks 会自动读取同一令牌文件；若曾用旧版脚本，请将令牌填入后再刷新 AI 网页。
   如需轮换令牌：在托盘或右键轮盘菜单点击「轮换本地监控令牌」，再复制新令牌替换 API_TOKEN（旧令牌立即失效）。

3. 校验并热更新打包（在 PowerShell 中执行）：
   cd D:\AIDeskTuber\langcore-live2d-studio
   pnpm.cmd run check:packs
   pnpm.cmd run build
   node scripts/package-portable-pet.mjs

可选配置（如果你有 DeepSeek 官方 API Key）：
   在系统环境变量中设置 DEEPSEEK_API_KEY（以及可选的 DEEPSEEK_BUDGET，默认 50 元对应 100% 满瓶），桌宠会自动每 5 分钟同步真实余额。
   也可以在桌宠水瓶面板输入/清除 DeepSeek Key；Key 现在由当前系统账户的 Electron safeStorage 加密保存，不再明文落盘。
   桌宠是不抢焦点的浮窗，无法直接 Ctrl+V：先在别处复制 API Key，再点面板里的「粘贴」按钮，最后点「保存」。
