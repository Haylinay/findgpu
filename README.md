# 全部 GPU 透传 / All GPU passthrough

基于 DSH 官方 `runnerCommand` 接口的**配置型 bundle**。适用于原生 Linux + Bubblewrap；接口锁定已安装的 DSH **0.2.2-rc.5**。不修改 DSH 安装源码，不安装驱动、CUDA、ROCm、oneAPI 或 Python 依赖。包名为兼容已有引用仍保留 `@local/dsh-local-cuda`。

> **0.2.0 权限扩大：不再限制工作区或文件策略模式，不再指定三块/三个 NVIDIA 设备。所有工作区，包括 read-only，都增加检测到的全部 GPU 设备访问。** 尚未安装到用户 profile，未完成真实 GPU/内核沙箱验收。打包和单元测试成功不代表驱动或计算运行时已可用。

## 行为和默认权限

- 每次启动 runner 重新发现设备，不限制显卡厂商、编号或数量；没有 GPU 时保留原始 bwrap argv，照常运行 CPU 命令。
- 对所有工作区一致处理，`workspace-write` 与 `read-only` 都增加读写 GPU 设备访问；cwd、首个 bind 或额外可写目录不再影响 GPU 授权。
- 完整保留 DSH 的只读根、最小 `/dev`、私有 PID namespace、`/proc`、`--die-with-parent`、临时目录和原工作区/额外目录 bind；仅在命令分隔符前增加必要的设备父目录和逐项 `--dev-bind`。不改变命令 argv、环境或 cwd。
- **不绑定整个宿主 `/dev`**。磁盘、输入设备等无关设备不因启用此包而暴露。枚举只读取下表节点，不递归，不跟随 `by-path` 等符号链接。

### 为什么 read-only 也可能使用 GPU？

DSH 0.2.2-rc.5 的官方“只读”权限选项设置 `sandbox: read-only` 与 `approval: ask`，并不因此卸载 Bash 等执行工具。**只读限制文件写入，不等于禁止运行程序**：在已有执行工具且其他权限允许时，可以读取并执行已有脚本，或由解释器直接执行内存中的代码；无需先新建脚本文件。实际程序若必须写缓存或输出文件，仍可能因只读限制失败。

本插件只给**已经获准、且经过 sandbox runner 启动的进程**增加 GPU 字符设备映射，不注册 Bash、不新增工具，也不绕过审批。若你的 Agent preset 没有执行工具或其他 GPU 调用能力，透传不会凭空赋予它运行脚本的能力。文件只读与 GPU ioctl/计算是不同权限面；本包明确允许后者，不把只读当成 GPU 禁用开关。

### 自动发现的 Linux 设备接口

| 位置 | 匹配的节点名 | 用途 |
|---|---|---|
| `/dev/dri` | `card数字`、`renderD数字`、`controlD数字` | 通用 DRM，覆盖 AMD、Intel、开源 NVIDIA、虚拟 GPU 等使用该接口的驱动 |
| `/dev` | `nvidia数字`、`nvidiactl`、`nvidia-uvm`、`nvidia-uvm-tools`、`nvidia-modeset`、`nvidia-nvswitch数字`、`nvidia-nvswitchctl` | NVIDIA 专有驱动、控制与多卡互连 |
| `/dev/nvidia-caps` | `nvidia-cap数字` | NVIDIA capability/MIG 等节点；不保证 MIG 软件配置可用 |
| `/dev` | `kfd` | AMD ROCm 计算接口，与 DRM 节点一起透传 |
| `/dev` | `mali`、`mali数字`、`kgsl-3d数字` | 常见 ARM Mali / Qualcomm GPU 接口 |
| `/dev` | `dxg` | 若存在则透传；不代表 WSL 整体兼容性已验证 |

这里的“全部”指通过上述内核接口发现的全部节点，无厂商 ID 过滤和固定数量上限，**不保证识别世界上所有驱动的私有设备路径**。用户空间库、宿主文件权限、cgroup/device ACL、驱动版本和硬件状态仍可能限制实际计算；不会自动加载驱动、改变设备权限或解除 `CUDA_VISIBLE_DEVICES` 等上游环境设置。

缺少可选设备目录正常跳过；匹配节点不是字符设备、节点或扫描目录为符号链接/非规范路径、扫描权限错误、扫描后设备消失、未知 profile 参数、配置错误或 bwrap 不可用时拒绝执行，退出码 `125`，不退回无沙箱执行。热插拔仅在下一次 runner 启动时重新发现。

## 配置和升级

`gpu-policy.json` 只保留可信管理员指定的绝对 bwrap 路径：

```json
{"bwrapPath":"/usr/bin/bwrap"}
```

0.1.0 的 `allowedWorkspaces`、`devices` 已删除。升级时使用新配置；残留旧字段会明确报错，避免误以为旧工作区白名单仍有效。没有环境变量或隐藏的工作区授权开关。

## 安装前必须确认

1. 在真正的宿主终端建立适合硬件的基线：NVIDIA 可用 `nvidia-smi -L` 与随包 CUDA 检查脚本；AMD/Intel 使用已经安装的对应驱动/运行时工具。先确保宿主本身能枚举设备并完成计算。
2. 核实 `/usr/bin/bwrap` 是否正确。**备份 sandbox 行的完整配置**，尤其 `runnerCommand`、`runnerFailureSignatures`、`probeTimeoutMs`。本包占用 profile 级 runner，不能与其他 runner 直接叠加；patch 替换的是完整 `config`，非默认 probe 超时须先在本包 patch 中保留。用户层覆盖可能使 bundle 不生效。
3. 可信 runner、配置、辅助模块、包元数据、Node 与 bwrap 及其父目录必须长期位于 profile 内**所有受限 agent 的工作区和额外可写目录之外**，不能在 `/tmp`。本地目录安装通常链接源码，不要从当前 agent 可写的开发目录直接启用。
4. 确认接受权限扩大：**只读文件策略仍允许 GPU 计算和 GPU ioctl**。暴露显示/控制/capability 节点可能影响宿主图形会话和其他任务；不限制显存、GPU 时间或设备间信息，不提供多租户隔离。保留文件约束不代表整体安全边界不变。

runner 会检查本次 profile 是否使自身、配置、辅助模块、包元数据、Node 或 bwrap 路径可写，发现即拒绝。这是纵深防御，不代替可信部署：Node 启动前已加载部分代码，检查不能弥补另一个会话或先前命令已篡改文件，也不能完全防御并发路径替换（TOCTOU）。Host 环境（含 `NODE_OPTIONS`、`LD_PRELOAD`）同样必须可信。danger-full-access 命令不经过此 runner，本包不约束那类已授权执行。

## 测试、打包和安装

无依赖、安装脚本或构建步骤。本环境使用 pnpm：

```bash
pnpm test
pnpm run check
pnpm pack --ignore-scripts --ignore-pnpmfile --pack-destination ..
```

有 npm 时也可用 `npm test`、`npm run check`、`npm pack --ignore-scripts`。压缩包包含测试代码，可解包复验。

### 从 GitHub Release 安装

源码仓库：[Haylinay/findgpu](https://github.com/Haylinay/findgpu)。发布版本见 [Releases](https://github.com/Haylinay/findgpu/releases)；使用 Release 附件中的 npm 格式 `.tgz` 插件包，而不是 GitHub 自动生成的 Source code 压缩包。该仓库是独立发布，不代表已进入 DSH Official 插件目录，也没有发布到 npm registry。

在兼容的 DSH 中让助手通过插件管理器安装固定版本（实际操作需要用户批准；本项目制作/发布阶段未安装）：

```json
{"action":"install_bundle","target":"https://github.com/Haylinay/findgpu/releases/download/v0.2.0/local-dsh-local-cuda-0.2.0.tgz"}
```

也可下载附件，在真正的宿主终端解包到 agent 不可写的长期可信目录，确认不会成为其他会话工作区，再通过 DSH **Plugins → Add plugin** 选择该目录。不要从当前 agent 可写的开发目录直接启用。安装后仍须核实实际解析出的目录不可被任何受限 agent 写入。

由助手安装时，应先列出 bundles 取得精确标识，再申请 `plugin_manager` 安装；示例（不会自动执行）：

```json
{"action":"install_bundle","target":"/ABSOLUTE/TRUSTED/dsh-local-cuda"}
```

不手工修改 profile 清单，不在 profile 目录运行 npm/pnpm，不复制进 DSH 安装源码。patch 使用 `process.execPath` 和 DSH 的 `createRequire(baseUrl).resolve('@local/dsh-local-cuda/runner')` 解析，无 shell 拼接。

安装后遵循 `application`、`warnings`、`nextStep`：`restart-required` 不是已经生效。用 Inspect 核对 sandbox Config 的实际 runner 路径和失败签名，在新会话验收。此 bundle 只修改已有 sandbox 行，不新增聊天工具或第二个 GPU 服务；插件管理器中显示“全部 GPU 透传”。更改已安装包应按管理器指示重新安装/重启，不直接修改使用中的可信代码。

## 部署后的验收矩阵

| 测试 | 预期 |
|---|---|
| 任意两个不同工作区 + workspace-write | 均透传全部检测到的 GPU 节点，不限编号/数量 |
| 任意工作区 + read-only | 同样透传全部检测到的 GPU，文件根仍只读 |
| AMD/Intel DRM 与 NVIDIA 混合、多 GPU | 无厂商筛选，无前三个/第一块限制 |
| 无 GPU 或可选目录不存在 | 正常运行，无新增设备 bind |
| 匹配设备为普通文件或符号链接、扫描无权限 | 明确 runner 错误，不执行用户命令 |
| bwrap 不可用、未知 profile 参数、旧配置字段 | 拒绝执行，不降级到无沙箱执行 |
| 项目外专用无敏感内容测试目录写入 | 仍被文件沙箱拒绝（不能是额外已授权可写根） |
| GPU 计算和显存使用 | 与宿主对应运行时基线一致；需真实运算而非只枚举 |

CUDA 专用辅助检查（不是通用 GPU 测试）：

```bash
python3 /ABSOLUTE/TRUSTED/dsh-local-cuda/scripts/check-cuda.py
```

此脚本仅用 Python 标准库，期望 `cuInit: 0`、`cuDeviceGetCount: 0` 且至少一个设备；不做实际计算，不适用于非 CUDA GPU。随后用项目**现有**运行时为每块实际可用的 GPU 分别完成计算，并与宿主枚举数量比对。AMD/Intel 应使用现有 ROCm、Level Zero、OpenCL 等适合其硬件的环境，不要为验收擅自安装或替换项目依赖。GPU 成功与文件约束两个方向均必须验收。

## 自动化验证边界

0.2.0 已通过 **146 项测试（0 失败、0 跳过）**；`lib/policy.js` 行/分支/函数覆盖率均为 100%，不代表整个 runner 或内核沙箱均已覆盖。测试以封闭 fake FS 检查设备发现、跨模式/工作区一致性、多厂商与多设备（含一次 210 个设备）、无设备处理、参数透传及可信路径保护。runner 黑盒拒绝测试带真实 `/dev` 扫描拦截，只验证错误路径，不启动真实 bwrap 或执行用户命令。未验证真实 GPU、真实内核沙箱、信号转发、安装/卸载或 SVG 实际渲染。

## 回滚与显示

通过 **Plugins** 停用/移除这个 bundle，而非关闭整个 sandbox。助手须先列出 bundles 获取精确名称，再用 `set_bundle` 或 `remove_bundle`。确认 runner 覆盖已撤销，完整恢复原自定义 runner（如有），依照运行时提示重载/重启，在新会话确认 GPU grants 消失且受限命令仍可执行。**不要先删除 runner 文件**，否则残留配置会使全部沙箱命令失败。

随包提供中英文元数据和原创 MIT 图标；不制作可选详情图，使用 README fallback，无 Client 插件或新页面，无需启动额外 Web 服务。未安装不能确认管理器实际渲染。升级 DSH 后必须重审参数协议，不能未经审阅跳过精确版本约束。
