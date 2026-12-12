# Changelog

## 0.6.0

- Recognize workspace-local CUDA PyTorch trees in target/<name>-env, with matching optional venv, overlay and app-python directories. Keep active environments, standard project virtual environments and explicit package paths intact.
- Select the unique compatible CUDA tree without running project code on the host. Skip CPU reference builds, known CPython mismatches, linked directories and ambiguous combinations.
- Expose package paths only to eligible sandboxed Bash commands. A last-on-PATH python entry forwards to python3 for these projects on systems missing python.

## 0.5.0

- Preserve an active Python environment inherited by DSH. Otherwise discover the nearest valid .venv or venv within the workspace for each eligible Bash invocation.
- Fall back to the original PATH. Remove the Node-relative private Python lookup. No package installation, activation scripts or additional compute tools are involved.
- Cover environment priority, workspace boundaries, incomplete environments and unchanged Bash commands in regression tests.

## 0.4.0

- Use ordinary DSH Bash for Python training and inference. Remove the gpu_python tool and the separate job process.
- Supply validated NVIDIA compute devices only to the workspace-write Bash profile through DSH's Bubblewrap runner interface. Preserve the original file policy and literal command.
- Support an optional installation-local Python environment without overriding an activated virtual environment. Keep workspace data, checkpoints and subprocesses in place.
- Use DSH's own timeout, cancellation and background job controls. Resource access now applies to all processes in an eligible Bash command.

## 0.3.0

- Add a DSH gpu_python tool for native, per-job NVIDIA CUDA execution. No daemon, manual GPU policy file or Docker is required.
- Resolve session policy on every call. Constrain Python to a non-root, offline Bubblewrap job with selected read-only inputs, isolated temporary storage, and explicitly returned output files.
- Discover verified NVIDIA CUDA devices on demand. Support system Python, matching project packages and optional DSH-local Python libraries.
- Add bounded logs, timeout and cancellation handling, regression tests and an opt-in PyTorch training test.
- The shipped bundle now registers a tool. The old custom runner and its configuration are kept only in the source tree. Ordinary Bash and the default DSH sandbox stay unchanged. This execution tool currently supports NVIDIA CUDA only.

## 0.3.0-dev.1 (unreleased)

- Change GPU access to deny-by-default. The administrator's explicit workspace and device allowlists both must be nonempty; all writable roots must match exactly. The default mode is workspace-write only; read-only never grants GPU access because the rc.5 profile has no workspace identity.
- Validate policy names, modes, canonical path syntax and uniqueness before filesystem access. Approved device names must be a subset of the existing GPU interface families; only canonical discovered character devices in that list can be selected. There are no wildcards, arbitrary devices or implicit workspace descendants.
- Do not scan host devices for denied sessions; leave their original confinement arguments unchanged. Keep the existing trusted-runner, profile and device validation, with no unconfined fallback.
- Add policy regression tests for missing configuration, exact scopes, additional writable roots, unavailable devices and read-only denial. The mock unit suite has 184 cases.
- Add a standalone, opt-in CUDA arithmetic smoke check requiring no external Python packages, and an opt-in real Bubblewrap file-isolation test using only disposable sentinels with GPU access denied.
- Keep the supported runner contract explicitly Bubblewrap-only. Landlock support is not added: DSH's custom runner accepts bwrap-compatible profiles and skips built-in runner selection.
- The released v0.2.0 package is unchanged; this development version is not published. Hardware smoke and profile unit tests are not a certification of end-to-end GPU passthrough or multi-tenant isolation.

## 0.2.0

- Removed workspace allowlists, file-policy mode gates and the fixed NVIDIA device list.
- Discover all matching character devices on each runner invocation, with no vendor ID filter or fixed device-count cap.
- Support vendor-neutral DRM nodes, NVIDIA control/compute/capability nodes, AMD KFD, and common mobile/virtual GPU interfaces. Unknown proprietary interfaces may need additional support.
- Preserve the original Bubblewrap file mounts and command argv; bind individual GPU nodes, never the entire host `/dev`.
- Continue CPU commands when no GPU is detected; reject malformed nodes, unknown profiles, legacy configuration keys and writable trusted runner paths without an unsandboxed fallback.
- Clarify that read-only restricts file writes, not execution tools already present. This bundle adds no execution tools and bypasses no approval policy.
- Include 146 passing tests, including a 210-device fixture; policy module line/branch/function coverage is 100%.

Requires native Linux, Bubblewrap, Node >=24.9.0 and exactly DSH 0.2.2-rc.5. Installation, real GPU computation and kernel sandbox behavior have not been validated. Read-only sessions with execution tools gain GPU device read/write access; no VRAM/time quota or multi-tenant isolation is provided.

## 0.1.0 (local draft)

- Initial workspace-scoped NVIDIA passthrough prototype, delivered locally but never installed or activated by the authoring session.
