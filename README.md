# Cardputer ADV 模拟器

在浏览器里运行 Cardputer ADV 固件。支持 3D 和平面模式，可模拟 AREA512 触摸扩展屏、TF 卡、体感、音频和虚拟 Wi-Fi。

## 快速开始

安装 Node.js 22.12 或更高版本，并通过 rustup 安装 Rust。首次构建需联网，并使用 `curl` 和 `tar` 自动获取乐鑫 ROM 和 M5Stack 示例固件。在项目目录运行以下命令。

```sh
npm ci
npm run dev
```

1. 打开 [本地模拟器](http://127.0.0.1:8000/)，展开左上角的侧栏。
2. 点击「启动」运行默认的 [M5Stack User Demo ADV-V0.3](https://github.com/m5stack/M5Cardputer-UserDemo/releases/tag/ADV-V0.3)，也可先选择自己的 ESP32-S3 合并固件（`.bin`）。使用双屏固件时，先勾选「AREA512 双屏」。

## 常用操作

界面默认跟随浏览器首选语言，中文环境显示简体中文，其他环境显示英文。可在侧栏顶部手动切换，浏览器会记住你的选择。

虚拟热点默认为 `cardputer-sim`，密码为 `11111111`（8 个 1）。可在侧栏「虚拟 Wi-Fi」中修改，点击「启动」生效。

- 左键拖动旋转视角，中键拖动平移，滚轮缩放。按住左 Shift 拖动可改变机身姿态。
- 右键打开快捷菜单。右键点击键帽可保持按下，再点一次松开。
- 电脑键盘的左 Alt 对应 Fn，F10 对应 G0，F12 复位。
- 侧栏可打开串口、网络监控和 TF 卡文件管理。刷新页面前请导出 TF 卡镜像以保留修改。

运行 `npm run build` 生成可静态部署的 `dist/` 目录。实现细节和素材来源见[架构说明](docs/architecture.md)。
