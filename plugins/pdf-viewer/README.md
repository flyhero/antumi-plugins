# PDF 预览

在 Antumi 的文件面板里点开 PDF，直接看内容，不用再打开别的应用。只读，不改文件。

需要 Antumi 0.23.4-beta.4 或更新版本。

## 能做什么

- 连续滚动看所有页，输入页码跳转。
- 放大缩小（按钮或触控板双指捏合），默认适合面板宽度，以最宽的一页为准。
- 搜索：⌘F（Windows、Linux 为 Ctrl+F）打开，回车到下一处，Shift+回车到上一处，Esc 关闭。
- 选中文字复制。
- 网页链接在浏览器里打开，文档内的链接跳到对应位置。
- 文件在磁盘上改了，预览跟着更新，停在原来的位置。

没有嵌入字体的 PDF 用系统里相近的字体显示，字形可能与原来略有不同。

## 看不到什么

- **扫描件**：能看，但里面的字是图片，不能搜索和复制。
- **批注和表单**：画在页面上的批注和已填的表单内容能看到，弹出的批注文字不显示，也不能填写。不运行 PDF 里的脚本；只有 XFA 内容的动态表单不显示。
- **全选复制**：只复制当前位置附近已经加载的几页，不是整份文档。
- **颜色**：不使用文件里的 ICC 色彩配置，印刷用的颜色可能与专业软件里略有不同。
- **大小**：Antumi 只读取 25 MiB 以内的文件。
- 需要密码才能打开的文件显示提示，请用其他应用打开。

## 安全

插件没有后台程序，不申请任何权限。预览页面由 Antumi 隔离：不能访问网络，不知道文件放在哪里，也不能读其他文件。

## 开发

要求 Node >=22.13。

```sh
# 在仓库根目录安装
npm ci
npm run check --workspace antumi-plugin-pdf-viewer
```

`check` 执行类型检查、单元测试和构建，生成 `dist/plugin/` 和 `dist/antumi-plugin-pdf-viewer-<version>.zip`，可在 Antumi 的「设置 → 插件」里从本地安装。

- `src/pdf/page.ts`：预览页面，用 pdf.js 自带的 `PDFViewer` 排版、搜索和选择文字。
- `src/pdf/layers.css`：从 pdf.js 的 `pdf_viewer.css` 里留下的必要部分，升级 pdf.js 时要对照检查。
- `src/pdf/worker.ts`：在后台线程解析 PDF。
- `bundle.mjs`：打包时对 pdf.js 的改动。查看器的框架不能联网、不能用 WebAssembly、只能跑经典脚本，所以把它平时按需下载的字符映射、标准字体和图片解码脚本都打进来，去掉用不上的 WebAssembly 和 Node 代码。改动按次数核对，pdf.js 变了会让构建失败，不会悄悄漏掉。
- 整个 `pdf/` 目录不能超过 8 MiB，目前约 7 MiB，升级 pdf.js 时留意，仓库的测试会检查。

## 第三方组件

- [pdf.js](https://github.com/mozilla/pdf.js)，Apache-2.0
- pdf.js 附带的字符映射（Adobe，BSD）、Foxit 字体（BSD）、OpenJPEG（BSD）和 JBIG2 解码器（PDFium），许可证全文保留在打包后的脚本里。它附带的 Liberation 字体是 GPL 授权，没有打包
