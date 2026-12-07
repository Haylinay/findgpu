# Changelog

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
