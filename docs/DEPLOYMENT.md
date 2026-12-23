# 双站生产部署

推送到 `main` 后，两个平台分别拉取同一个提交。检查发布结果时，请核对两边的提交 SHA。

| 站点 | 自动触发方式 | 查看记录 |
| --- | --- | --- |
| [Cloudflare 公益站](https://langcore-live2d-studio.togetherconsider.workers.dev/) | GitHub Actions 的 [deploy.yml](../.github/workflows/deploy.yml) | [Actions](https://github.com/Misakago/langcore-live2d-studio/actions/workflows/deploy.yml) |
| [国内站](https://live2d.misakamikoto.tech/) | EdgeOne 关联 GitHub 仓库，生产分支为 `main`，开启自动部署 | [腾讯云控制台](https://console.cloud.tencent.com/edgeone/pages) 中的「构建部署」 |

## 国内站构建设置

在 EdgeOne 的 `langcore-live2d-studio` 项目中使用 Vite 预设、Node.js 22、根目录 `./` 和输出目录 `dist`。

- 安装命令为 `npx --yes pnpm@12.8.1 install --frozen-lockfile --ignore-scripts`。
- 编译命令为 `npm run build`，只调用项目定义的构建脚本。
- 升级 [package.json](../package.json) 中的 `packageManager` 时，同步更新控制台安装命令。仓库使用 `pnpm-lock.yaml`，用 `npm ci` 会因缺少 npm 锁文件而失败。

## 验证与重试

1. 在两个平台查看对应提交的生产部署记录。若某一侧失败，先检查安装、编译和上传日志，再在该平台重试最新的 `main` 提交。
2. 分别打开两个站点，检查工坊最新条目和图片。直接请求图片时应返回图片类型，单页应用回退到 HTML 也可能返回 HTTP 200。
3. Cloudflare 另有 Worker 接口和无损 WebP 优化步骤。国内站发布静态页面，验证时应比对提交和实际内容，两个平台的构建文件名可能不同。
