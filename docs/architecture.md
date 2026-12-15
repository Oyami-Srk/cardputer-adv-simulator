# 构建与运行约定

## 构建输入

- [rust-toolchain.toml](../rust-toolchain.toml) 固定 Rust 及 **wasm32-unknown-unknown** 目标。[Cargo.lock](../Cargo.lock) 锁定 Cargo 依赖，构建启用 **--locked**。
- Cargo 锁定 [esp32sim PR #490](https://github.com/mikroverk/esp32sim/pull/490) 的公开提交 **732166c4**，保留 SPI TX DMA 续传。Vite 通过 **cargo metadata --locked --offline** 定位同一提交中的 JIT。首次构建需要联网拉取源码。升级时同步更新 Cargo.toml 的三个 rev 和 Cargo.lock，重启开发服务器并复核 LCD 显示及 JIT 启动。
- [.cargo/config.toml](../.cargo/config.toml) 保存 WASM 编译参数。[build.rs](../build.rs) 让 WASM 导出可增长的间接函数表，供 esp32sim JIT 使用。
- npm 与 pnpm 分别使用 **package-lock.json** 和 **pnpm-lock.yaml** 锁定 Three.js 和 Vite。构建时从 Cargo 锁定的 esp32sim 源码目录读取 MIT 许可证，和 Three.js、M5Stack 网格的许可证一起发布。
- ESP32-S3 ROM 取自乐鑫 [esp-rom-elfs 20260528](https://github.com/espressif/esp-rom-elfs/releases/tag/20260528) 的 **esp32s3_rev0_rom.elf**，SHA-256 为 `c0ce0f338d1de1bdc6efbef1591779a2a42c1ab7d759d3c6ae8ae63a7dd34cfd`。[乐鑫授权说明](https://github.com/espressif/esp-rom-elfs/blob/20260528/README.md#copyrights-and-license)列明 ELF 采用 Apache-2.0。Vite 在开发和构建时调用 [tools/assets.mjs](../tools/assets.mjs)，从乐鑫 GitHub Release 或官方镜像获取压缩包，分别校验压缩包和 ELF 的 SHA-256。仅缓存校验通过的 S3 文件到 `target/browser/`，随站点发布 ROM 和[许可证](../tools/LICENSE-esp-rom-elfs)，Git 不跟踪 ROM。**npm run build** 调用 Cargo 并将 WASM、锁定版本的 JIT 与网页资源一起打包。
- 默认固件来自 [M5Stack User Demo ADV-V0.3](https://github.com/m5stack/M5Cardputer-UserDemo/releases/tag/ADV-V0.3)。开发和构建时校验发布文件的 SHA-256 并缓存到 `target/browser/`，发布包包含固件及[项目许可证](../tools/LICENSE-M5Cardputer-UserDemo)。用户选择本地固件时跳过默认固件请求。

## 设备模型

[Cardputer ADV](../web/assets/models/cardputer-adv.glb) 和 [AREA512](../web/assets/models/area512.glb) 使用 glTF 2.0 二进制格式。外壳源于 M5Stack 官方的 [Cardputer ADV STL](https://github.com/m5stack/M5_Hardware/blob/master/Products/K132-Adv_Cardputer-Adv/Structures/Cardputer-Adv.stl)，扩展屏源于上一级项目的 **CapTFT_V2.f3d**。两份 GLB 由已有的装配网格转换而来。Vite 直接发布仓库中的 GLB，构建网站无需安装 CAD 工具。

用 Blender 修改时，分别导入两份 GLB，保留共同的装配原点和部件名。按原文件分开导出为 **glTF Binary (.glb)**，使用米、Y 轴朝上，关闭网格压缩。每个部件保留一个独立的、带索引的三角网格。键帽和电源键由程序生成，导出时无需添加。

- **cardputer-adv.glb** 包含 `top`、`bottom`、`topRight`、`topLeft`。
- **area512.glb** 的固定部分包含 `mount`、`connector`、`hingeLeft`、`hingeRight`、`hingeBrace`。保留名为 `hinge` 的旋转中心，初始姿态为展开 120°。其子组 `displayAssembly` 包含 `lid`、`lidLeft`、`lidRight`、`pcb`、`frame`、`lcd`、`lcdLead`、`lcdCable`。
- **web/world.mjs** 使用 Three.js 的 GLTFLoader 读取模型，将节点变换应用到顶点并换算为毫米。铰链中心取自 `hinge` 节点，固定件和活动件的归属由 `addParts` 调用指定。
- **web/device-art.mjs** 仅绘制键盘。**web/device-prints.mjs** 直接使用 M5Stack 官方的 [正面](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Cardputer-Adv_05.webp)、[底面](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Cardputer-Adv_06.webp)、[后侧](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Cardputer-Adv_11.webp) 和 [Grove 侧面](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Cardputer-Adv_12.webp) 照片（1200 × 1200 WebP），原图位于 **web/assets/textures/**，随站点打包，运行时无需请求外网。照片与硬件网格的授权范围需分别确认。
- **web/device-prints.mjs** 按 32° 折角分开法线，按凹面位置投影照片，再合并位置、法线和 UV 相同的顶点。更换 CAD 时需复核贴纸边界、屏幕开孔、螺丝承座与接口位置。

## 书桌与视角

**web/study.mjs** 把 [Artist Workshop](https://polyhaven.com/a/artist_workshop) 实景全景图投影到固定的房间内壁，并用 [Wood Table 001](https://polyhaven.com/a/wood_table_001) 的 2K 漫反射贴图渲染书桌。两份 Poly Haven 素材均为 CC0。模型、书桌、笔记本、铅笔和房间共用世界坐标。旋转观察只移动相机。切换外屏、调整铰链或改变 IMU 姿态后，按可见实体网格的最低点贴合桌面，同步更新相机目标高度和投影。屏幕刷新沿用已有阴影。相机接近桌面时，文具和桌面依次淡出，便于从下方查看背壳。

**web/skybox.mjs** 在浏览器解码本地全景图，生成最大 4096 × 2048 的墙面贴图和预览。**web/study.mjs** 为环境反射单独使用 1024 × 512 的副本，切换时释放旧纹理。自选图片保存在同源 IndexedDB 数据库 **cardputer-sim-environment** 中，恢复默认后删除。文件解码失败时保留当前场景。

## 浏览器与 WASM 的边界

**app.mjs** 负责 DOM、设备输入和文件。启动时将固件和 TF 卡配置交给 Module Worker。Worker 首次启动时从本站并行加载 ROM 和 WASM。同一页面后续启动复用已验证的 ROM，失败后可再次点击启动。Worker 管理唯一的模拟实例，通过 **booted**、**frame**、**tf** 和 **error** 消息返回结果。调试显示时先在 DevTools 查看 Worker 是否收到了 **boot**，再检查串口与帧消息。

**worker.mjs** 通过 **cardputer_alloc** 在 WASM 内分配输入空间，通过 **cardputer_free** 释放。二进制接口以指针和长度传递数据。**cardputer_frame** 返回 RGB565，Worker 将它转换为 RGBA 后把独立缓冲区移交给主线程。**cardputer_bytes** 的地址指向复用的输出缓冲区，串口、错误和 TF 数据都应在下一次调用重写缓冲区前解码或复制。WASM 内存增长后应重新创建视图。

显示尺寸和键盘矩阵跨越 JS 与 Rust。修改它们时，核对 **web/app.mjs**、**web/worker.mjs**、**web/world.mjs** 以及 **src/board/** 的映射。模拟器在浏览器 Worker 内使用真实时间作为 RTC 输入。

**src/board/imu.rs** 用公开的 I2cDevice 接口包装上游 BMI270，复用上游的初始化、特性页和传感器时钟。板级适配器按两个通道的采样率锁存实时数据，维护数据就绪标志。**cardputer_imu** 接收三轴加速度（g）和三轴角速度（°/s），由板载 I²C 地址 0x69 的 BMI270 按固件设置的量程和电源状态转换为寄存器读数。世界坐标 X、−Z、Y 对应传感器 X、Y、Z。仅机身横滚和俯仰改变读数，环绕相机、平移及缩放不影响姿态。Worker 每 8 ms 模拟时间向目标姿态推进，每轴每步最多 8°，并用角度差估算角速度。启动和恢复时直接使用当前姿态，避免虚假角速度。当前加速度只包含重力分量。

虚拟热点使用 esp32sim 的以太网抓包接口。**cardputer_network** 将方向、模拟时钟时间戳和帧内容通过临时输出缓冲区交给 Worker。**web/network.mjs** 接收 Worker 移交的独立缓冲区，保留近期帧并生成 Ethernet linktype 的 PCAP。

**cardputer_speaker** 按 GPIO42 上的 I²S 输出路由取出单声道 PCM16，并连同采样率交给 Worker。Worker 每推进 8 ms 模拟时间就独立取出音频，按实际耗时估算模拟倍率。**web/speaker-worklet.mjs** 使用环形缓冲区，启动时预缓冲约 80 ms，再根据模拟倍率与缓冲余量平滑调整读速。默认开启「保持音调」，通过 WSOLA 将模拟时间与波形播放位置分开。通常每 24 ms 在预期位置附近 ±6 ms 内搜索相似波形，使用最多 8 ms 的余弦窗交叉淡化。两次拼接之间按原始音高播放，仅为匹配输出设备采样率做线性插值。静音段跳过搜索，缓冲不足时缩短处理窗口。关闭后直接按模拟倍率线性重采样，低速时音调降低。切换时保留缓冲并交叉淡化，偏好保存在当前站点的 localStorage 中。出现欠载时对音频边缘做约 2 ms 的淡入淡出。暂停、关机和复位会清空队列。无法使用 AudioWorklet 时，回退到按模拟倍率排程的 AudioBufferSourceNode。

麦克风输入先经过独立的 GainNode（默认 −35 dB，可调范围 −48 至 0 dB），再由 AudioWorklet 对超过 75% 满幅的峰值做软限幅并分批采集，Worker 经 **cardputer_microphone** 把 PCM16 送入 esp32sim 的引脚路由输入，虚拟接线为 BCLK GPIO41、WS GPIO43、数据 GPIO46。麦克风图的输出保持静音，采集只在用户授权后开启。[M5Stack Cardputer ADV 音频引脚](https://docs.m5stack.com/en/core/Cardputer-Adv)

默认的 FAT32 卡和导入的 TF 镜像由 Worker 持有。应用通过 **cardputer_prepare_tf** 选定卡镜像，通过 **cardputer_edit_tf** 在关机状态打开 FAT 卷并执行文件操作。固件的 SD SPI 与文件编辑器使用同一个 **SdImage**。更换镜像后，点击「启动」重新创建固件使用的卡设备，关机编辑同一张卡后可直接开机。网页关闭前可导出镜像。

## 手工验收

1. 执行 **npm ci** 和 **npm run build**。用 **cargo fmt --check** 检查项目 Rust 源码。
2. 执行 **npm run dev**，修改 CSS 并确认页面样式原地更新。修改本项目 Rust 源码，确认 Cargo 重建成功后 Vite 才刷新页面。
3. 执行 **npm run preview**，直接启动默认固件。官方 Demo 取消勾选 AREA512，AREA512 固件勾选双屏。检查显示、键盘、TF 保存，以及重新选择本地合并固件（.bin）后启动。

## 板型自动识别

部分 M5GFX 固件在启用硬件 SPI 和 I²C 前，会先用 GPIO 读取 ST7789 的 ID 并探测键盘。内屏在 GPIO35 上响应 0x04，键盘通过 GPIO8/9 在第九个时钟应答 0x34 写地址。正常寄存器访问仍走硬件总线模型。
