# VidBoost 油管特调版

这是一个面向 Chromium 浏览器的视频增强扩展，Fork 自 [tunecc/VidBoost](https://github.com/tunecc/VidBoost)。

本仓库是个人维护的修改版，不与上游发行版本或商店版本保持同步。

## 相对上游的主要改动

- 改为简体中文单语言界面，移除语言切换。
- 移除扩展总开关，已启用的功能直接按各自设置生效。
- 简化 h5player 倍速设置：提供 1x、1.5x、2x、2.5x、3x 预设；新视频加载后自动应用选定倍速而不恢复为 1x，方便连续播放；按 ` 键可在 1x 与选定倍速之间切换。
- 在支持的网站视频标题旁显示当前倍速。
- 优化 YouTube 自渲染字幕的默认样式和加载流程：支持跟随 YouTube 的自动翻译字幕；没有可用字幕时停止重复检测。
- 此版本仅保留 Chromium 打包流程，不包含 Firefox 专用构建、打包与诊断模块。

## 功能

### 通用

- h5player 倍速控制：新视频自动沿用选定倍速
- 自动暂停：支持全站、指定站点和自定义域名
- 视频统计面板网速换算

### YouTube

- 屏蔽数字键跳进度
- 禁用双击全屏／极速暂停
- 自动切换原始音轨
- 显示当前 CDN 国家
- 视频底部进度条
- 会员视频过滤
- 字幕：新视频默认始终开启 CC，也可切换为保持上一次的 CC 开关状态；自渲染字幕支持跟随 CC 开关、自动翻译、字体和样式定制

## 开发

```bash
npm install
npm run dev
```

常用校验：

```bash
npm run check
npm run validate:chrome-package
```

构建后的 Chrome／Edge 扩展位于 `dist/`。

## 致谢

- 上游项目：[tunecc/VidBoost](https://github.com/tunecc/VidBoost)
- h5player：[xxxily/h5player](https://github.com/xxxily/h5player)
