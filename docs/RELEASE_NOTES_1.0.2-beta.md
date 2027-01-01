# WorkBuddy Codex 1.0.2 Beta

发布日期：2027-01-02

这个版本把内置桥从 workbuddy-to-dsh 1.27.2 升级到 **1.31.3**，修复 WorkBuddy 5.13.2 国内版对话后反复出现 401 / 12153、桌面端自动退出登录的问题，同时保留并合并了 WorkBuddy Codex 自 1.0.1 Beta 起的全部客户端补丁。

## 主要更新

### 内置桥升级：workbuddy-to-dsh 1.31.3（含 1.28–1.31 累积修复）

- 修复 WorkBuddy 5.13.2 国内版对话后返回 `401 / 12153: refresh token failed: invalid_grant: refresh token revoked`、随后桌面端自动退登的问题。
- 设备令牌改用官方 `WorkBuddy-app.exe` 宿主进程（`ELECTRON_RUN_AS_NODE=1`），对齐 5.13.2 的入口、协议头、请求体、会话心跳与令牌刷新：
  - 国内入口与计费走 `https://www.workbuddy.cn`；
  - `X-Client-Platform: windows`、`X-Product: SaaS`；
  - 支持 gzip 请求体与 UUIDv7 会话 ID；
  - 心跳与上报走 `/v2/plugin/auth/sessions/report`、`/heartbeat`；
  - 刷新请求带 `X-Auth-Refresh-Source: plugin`，不再把 refreshToken 塞进 `Authorization`。
- 修复 403 code 11140 触发刷新与风控轮询的路径；凭据已被拒绝或账号受限时暂停后台刷新；账号池按账号隔离，避免相互影响。
- 上游提醒：风控收紧期间不要频繁切换 IP / VPN 或连续重新登录，国内服务建议直连。

### 保留的 WorkBuddy Codex 客户端补丁

- **双地区 SDK / 设备令牌隔离**：国内版与国际版 WorkBuddy 并存时，按当前账号地区分别选择 SDK、设备令牌和请求身份；保留 `tests/test-device-region.mjs`（6 个场景）。该补丁与本版上游 1.31.3 合并，双 provider 的启动、刷新、暂停和停止均已按新上游结构适配。
- **Codex 模型管理页面与接口**：勾选模型、设默认、应用/还原，修改前自动备份 Codex 配置。
- **托盘账号切换**与托盘启动 / 停止 / 重启 / 开机自启 / 检测更新。
- **模型目录被删后自动回填**。
- **8790 端口冲突修复**：账号掉线（桥返回 503）或换账号时先停旧桥，再以当前账号启动；保留 `tests/test-8790-fix.mjs`（7 个场景）。
- **页问（Tabbit）控制台与模型网关接入、账号池**。
- **打包版 Node 路径适配**：`WorkBuddy-Codex\versions` 不再被会话 Node 检测逻辑误判；启动器版本升级为 `1.0.2.0` / `1.0.2 Beta`。

## 验证

- 构建：`payload.zip` 由发布工作区的 `app/**` + `runtime/node.exe` + `Node-LICENSE.txt` 生成；启动器 exe 由 `src/WorkBuddyCodex.cs` 编译并内嵌该 payload。
- `tests/test-8790-fix.mjs`：**7/7 通过**（端口冲突与登出 503 无回归）。
- `tests/test-device-region.mjs`：**6/6 通过**（双地区 SDK / 设备令牌隔离无回归）。
- 发布包内容：`WorkBuddy-Codex.exe`（37,202,432 字节）与 `使用说明.txt`（9,271 字节）。压缩包与源码使用说明一致。
- 版本资源：`1.0.2.0` / `1.0.2 Beta`。

## 发布物与校验值（SHA-256）

| 文件 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `WorkBuddy-Codex-1.0.2-beta.zip` | 36,962,710 | `92764164b4c5d87402d57c1aed8fa37a982cbc49f17f004a612ec7a4dae75e77` |
| `WorkBuddy-Codex.exe`（包内 / 构建产物） | 37,202,432 | `5d4baf1a5f8be089c0e2dd997bd905a1f9266d8f895e1e759e004d36f1e34b00` |

完整校验文本见 Release 附件 `SHA256SUMS.txt`。内嵌 payload 的 SHA-256 为 `cc64f0ef226b4ac4dc06dc8a5c4684627458273972c01051a45970854a8db51f`（版本指纹 `cc64f0ef226b4ac4`）。仓库与发行包不含任何账号、令牌或私有密钥。

## 升级提示

1. 从本 Release 下载 `WorkBuddy-Codex-1.0.2-beta.zip`，解压到桌面或 `D:\WorkBuddy-Codex\` 等普通目录（不要放在受文件沙箱限制的工作区里）。
2. 如果旧版还在托盘里运行，先右键「退出托盘」；再启动新的 `WorkBuddy-Codex.exe`（新版会解压到独立的新版本目录，旧目录不影响）。
3. 旧会话若已被上游吊销，重新登录一次 WorkBuddy 桌面版即可；不要因反复出现 12153 就连续重新登录，短期内也不要频繁切换网络出口或 VPN。
4. 如仍异常，查看 `%LOCALAPPDATA%\WorkBuddy-Codex\versions\<新版本指纹>\app\bridge\bridge.log` 里 `device token ready` 的 `channel` / `variant`（国内账号应为 `109144 / domestic`）以及 `refresh failed` 的返回值，并确认没有旧版托盘同时运行。

## 旧版本

- **1.0.1 Beta**（2026-12-24）：修复双版本 WorkBuddy 并存时跨区取设备令牌导致 401/12153、桌面端自动退出；请求身份按账号地区隔离。
- **Zero**（2026-12-23，原 tag `v1.27.2-client.1`）：首个公开版本，基于 workbuddy-to-dsh 1.27.2 的单文件打包客户端。

- 完整说明与截图：[README](https://github.com/sxx4042/workbuddy-codex-client#readme)
- 用户文档：[docs/使用说明.txt](https://github.com/sxx4042/workbuddy-codex-client/blob/main/docs/使用说明.txt)
- 本项目基于 [Ianzhyh/workbuddy-to-dsh](https://github.com/Ianzhyh/workbuddy-to-dsh) v1.31.3，非官方项目，与腾讯/WorkBuddy/OpenAI 无关联。
