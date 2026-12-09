# findgpu

让 DeepSeek Harness 的 Bubblewrap 沙箱访问宿主 GPU，无需修改 DSH 源码。

## 功能

- **自动发现**：每次启动沙箱命令时扫描 GPU 设备，不需要手填设备列表。
- **多显卡支持**：不按厂商、编号或数量筛选，适用于所有工作区。
- **按需透传**：逐个映射 GPU 设备节点，不挂载整个宿主 `/dev`，保留原有文件沙箱挂载。
- **无卡不影响使用**：未发现 GPU 时仍可正常运行 CPU 命令；配置或设备异常时停止执行，不退回无沙箱运行。

支持通用 DRM（AMD、Intel 等）、NVIDIA、AMD KFD，以及常见 Mali、Qualcomm 和虚拟 GPU 设备接口。未知驱动的私有设备路径可能需要额外适配。

## 环境要求

- 原生 Linux + Bubblewrap
- DSH **0.2.2-rc.5**
- Node.js **≥ 24.9.0**
- 宿主已安装对应显卡驱动及所需计算运行时，并能正常使用 GPU

插件只负责设备透传，不安装 CUDA、ROCm、驱动或项目依赖。

## 安装

在 DSH 对话中发送：

```text
请通过插件管理器安装这个插件：
https://github.com/Haylinay/findgpu/releases/download/v0.2.0/local-dsh-local-cuda-0.2.0.tgz
```

批准安装后，按管理器提示重载或重启，并在新会话中验证 GPU 是否可用。

也可前往 [Releases](https://github.com/Haylinay/findgpu/releases) 下载插件包和 SHA256 校验文件。请选择 Release 附件中的 `.tgz` 安装包，不要使用 GitHub 自动生成的 Source code 压缩包。

## 配置

默认使用 `/usr/bin/bwrap`。若宿主安装路径不同，请在安装前修改 [gpu-policy.json](https://github.com/Haylinay/findgpu/blob/main/gpu-policy.json)：

```json
{
  "bwrapPath": "/usr/bin/bwrap"
}
```

不需要配置工作区白名单或 GPU 数量。从旧版升级时，删除 `allowedWorkspaces`、`devices` 等旧字段。

## 注意事项

- 本插件接管 profile 的 sandbox runner，并替换该项的完整配置。安装前备份原配置；不能与其他自定义 runner 直接叠加，非默认 `probeTimeoutMs` 需自行保留。
- 插件目录、配置、Node 和 Bubblewrap 必须位于所有受限 Agent 不可写的位置。不要从 Agent 可写的工作区直接启用本地源码目录。
- GPU 访问可能影响宿主显示和其他计算任务；插件不提供显存配额、GPU 时间限制或多租户隔离。

## 卸载

在 DSH 插件管理器中停用或移除“全部 GPU 透传”，按提示重载或重启；若原先使用自定义 runner，请恢复其配置。不要在停用前直接删除 runner 文件。

## 开发

无需安装额外 npm 依赖，也无需构建：

```bash
pnpm test
pnpm run check
pnpm pack --ignore-scripts
```

现有 146 项自动化测试覆盖设备发现、参数校验和透传策略；真实 GPU 计算及内核沙箱行为仍需在目标机器验证。

## License

[MIT](https://github.com/Haylinay/findgpu/blob/main/LICENSE)
