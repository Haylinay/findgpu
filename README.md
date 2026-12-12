# findgpu 0.6.0

在 DeepSeek Harness 里用普通 Bash 运行 Python 和 NVIDIA CUDA。插件不注册计算工具，模型无需选择专用入口。

## 使用

在 DSH 的插件管理中安装本地安装包，或使用下面的命令。

```bash
dsh plugin --profile web add /absolute/path/local-dsh-local-cuda-0.6.0.tgz
```

选择「工作区可写」，在 DSH 的 Bash 里直接运行以下命令。

```bash
python3 -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0))"
python3 train.py
```

若环境提供 `python`，也可以用 `python train.py`。模型和数据仍需像普通 PyTorch 程序一样选择 CUDA。下面的示例会计算一次梯度。

```python
import torch
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
model = torch.nn.Linear(4, 1).to(device)
x = torch.ones(16, 4, device=device)
loss = (model(x) - 2).square().mean()
loss.backward()
print(loss.device, loss.item())
torch.save(model.state_dict(), "model.pt")
```

工作目录、参数、重定向、管道、虚拟环境、数据目录、权重和日志均沿用 Bash 和 DSH 文件策略。文件直接保存在工作区，无需列出输入和输出。执行时限、后台任务与取消操作均由 DSH 原生 Bash 管理。

## 环境

- 原生 Linux，DSH 0.2.2-rc.5，Node.js 24.9+，可正常工作的 `/usr/bin/bwrap`。
- 已有 NVIDIA 驱动和相应设备权限。训练 PyTorch 模型需 CUDA 版 PyTorch。插件不安装驱动、Python 或模型框架。无需 Docker、常驻服务或手动填写工作区和设备列表。
- 本版本支持 DSH 原生的一次性 `bash -c` 执行器。交互终端、自定义 Shell、其他执行器和只读会话不额外分配设备。完全权限模式由 DSH 直接执行，不经过本插件。

## 如何选择 Python

只要已有环境能运行 CUDA 版 PyTorch，就不需要为 findgpu 单独创建环境。在工作区可写的普通 Bash 中，findgpu 按以下顺序使用 Python。

1. DSH 已继承激活的 venv、Conda 环境或显式 Python 环境设置时，保留原来的 `PATH`。不覆盖 `VIRTUAL_ENV`、`CONDA_PREFIX`、`PYENV_VERSION`、`PYTHONHOME` 或 `UV_PROJECT_ENVIRONMENT`。
2. 否则从 Bash 的起始工作目录往上找，最多找到工作区根目录。最近的环境优先，同一目录先查 `.venv` 再查 `venv`。找到后仅为本次沙箱内的 Bash 及其子进程设置 `VIRTUAL_ENV`，并将该环境的 `bin` 加到 `PATH` 开头。环境应有 `pyvenv.cfg` 以及可执行的 `bin/python` 和 `bin/python3`。跳过链接到外部的环境目录、替换 Bash 的环境和不完整的环境。
3. 没有以上环境、且没有预设非空 `PYTHONPATH` 时，在工作区内由近到远检查 `target/*-env`。找到唯一可识别的 CUDA PyTorch 目录后，仅为本次沙箱内的 Bash 及子进程自动设置 `PYTHONPATH`。已有 `python` 命令优先。系统只提供 `python3` 时，插件在 `PATH` 末尾提供兼容入口，让 `python train.py` 也可以运行。
4. 未找到时，直接沿用 DSH 的 `PATH`。显式指定解释器路径始终有效。

### 使用项目自己的依赖目录

以 DeepInfer 为例，从 `bevy_infer` 工作区启动 Bash，直接运行 `python train.py` 即可。插件按以下顺序选择已存在的目录，无需手动设置环境变量。

| 目录 | 用途 |
| --- | --- |
| `target/deepinfer-sm120-env` | CUDA PyTorch |
| `target/deepinfer-sm120-overlay` | 可选的算子依赖 |
| `target/deepinfer-app-python` | 可选的应用依赖 |

识别规则适用于 `target/<名称>-env`。插件检查 `torch/__init__.py`、`torch/lib/libtorch_cuda.so` 和 `torch/_C` 原生扩展。能从解释器文件名判断 CPython 版本时，会跳过版本不匹配的扩展。可配套使用同名的 `-venv` 和 `-overlay`，查找 `-app-python` 时去掉名称末尾的 `-sm120` 等架构标记。仅 CPU 版的参考环境不会入选。

只检查工作区内起始目录及其上级的对应目录，跳过链接到外部的依赖目录。不会执行项目脚本来探测环境。遇到同级多套匹配、无法完整读取或扫描超过 1024 项的构建目录时保留现有环境。任意命名的其他包目录和不兼容的 Python 版本仍需项目自行处理。

插件不执行激活脚本，不下载依赖，不向项目注入其他环境的包。选中的环境只有 CPU 版 PyTorch 时，插件不会自动切换环境。DSH Web 服务无法继承另一个终端中临时激活的环境。项目环境在每次 Bash 启动时选择，命令中途的 `cd` 不会触发重新选择。请只使用可信项目，因为项目环境的 `bin` 也可能提供其他命令。

## 权限与兼容性

使用 DSH 的 `runnerCommand` 配置。保留原有只读根、工作区可写范围、临时目录和 PID 隔离。每次执行普通工作区 Bash 时校验已有的 NVIDIA 计算卡、控制和 UVM 字符设备，逐个提供给该命令。没有驱动、设备不完整或可见性限制无法可靠映射时保留普通 CPU 运行能力。无法验证沙箱参数或无法启动 Bubblewrap 会直接报告错误。

GPU 对整条 Bash 命令及其子进程可见。与 0.3.0 的独立计算任务不同，使用者、文件和网络策略均跟随 DSH Bash。没有独立显存、计算时长或多租户隔离。请在可信单机工作区使用。插件和运行时应安装在工作区之外。

本插件替换 profile 的 sandbox 配置，不能叠加另一套自定义 runner。运行时不读早期开发版的 `gpu-policy.json`。从 0.3.0 升级后 `gpu_python` 将消失，旧会话的历史消息仍可能提及旧工具。可在插件管理中停用或卸载以恢复原有配置。

## 开发

`pnpm run check` 和 `pnpm test` 运行语法检查和单元测试。源码中的旧策略仅用于回归检查，不打包。要在有真实显卡的主机上测试，使用一个独立测试目录，并将仓库放在该目录和 /tmp 之外。

```bash
FINDGPU_ISOLATION_TEST_ROOT=/path/to/test-dir FINDGPU_TEST_GPU=1 pnpm test
```

[MIT](LICENSE)
