# WorkBuddy Codex 客户端 — 把 WorkBuddy 积分接入 Codex

**在 Codex 里使用你自己 WorkBuddy 账号的积分/额度。** Windows 单文件 exe，免装 Node.js、免装 DSH，双击运行，在图形化页面里勾选模型、设默认、一键应用到 Codex（桌面版和 CLI 都可以）。

当前版本：**1.0.2 Beta**（2027-01-02）

`WorkBuddy` `Codex` `CodeBuddy` `OpenAI 兼容接口` `Responses API` `本地桥` `Windows 单文件`

![客户端接入：一键把 WorkBuddy 模型写入 Codex 配置](docs/screenshot-client-access.png)

![可用模型：60 个模型目录、倍率与上下文一览](docs/screenshot-models.png)

## 它解决什么问题

WorkBuddy 的模型额度只能在 WorkBuddy 自己的界面里用，Codex 用不了。这个客户端在本机起一个回环桥（127.0.0.1:8790，OpenAI 兼容接口），把你自己账号的模型接进 Codex 的模型选择器，调用时照常扣你自己的 WorkBuddy 积分。

适合：已经有 WorkBuddy 账号、想在 Codex 里用 DeepSeek / GLM / Kimi / MiniMax 等模型，又不想装 Node.js、不想手改 config.toml 的 Windows 用户。

## 1.0.2 Beta 更新：上游 1.31.3，修复登录反复失效

1.0.2 Beta 把内置桥从 workbuddy-to-dsh 1.27.2 升到 **1.31.3**，同时保留全部客户端补丁。最关键的修复来自上游 1.31.3：

- 修复 WorkBuddy 5.13.2 国内版对话后出现 `401 / 12153: refresh token failed: invalid_grant: refresh token revoked`、桌面端随后自动退出登录的问题。
- 设备令牌改用官方 `WorkBuddy-app.exe` 宿主进程（`ELECTRON_RUN_AS_NODE=1`），并对齐 5.13.2 的入口、请求头、请求体、会话心跳与令牌刷新语义：国内入口计费走 `www.workbuddy.cn`，`X-Client-Platform: windows`、`X-Product: SaaS`，支持 gzip、UUIDv7，会话上报 `/v2/plugin/auth/sessions/report` 与 `/heartbeat`，刷新请求带 `X-Auth-Refresh-Source: plugin`，不再把 refreshToken 放进 `Authorization`。
- 修复 403 code 11140 的续期与风控轮询；凭据已被拒绝或账号受限时暂停后台刷新，避免把问题放大；账号池按账号隔离。

本客户端还保留并合并了自 1.0.1 Beta 起的双地区补丁：同时安装国内版和国际版 WorkBuddy 时，按当前账号地区分别选择 SDK、设备令牌与请求身份，避免跨区取令牌再次触发 401 / 12153。**客户端只读 WorkBuddy 登录文件，不会回写你的桌面端登录状态。**

> 升级后如果仍遇到 12153：先在托盘里「重启服务」或退出旧版再启动 1.0.2 Beta；旧会话若已被上游吊销，重新登录一次即可。不要反复登录，短期内也不要频繁切换网络出口或 VPN；连续多次 12153 仍异常时，查看桥日志里的 `device token ready` 与最新的 `refresh failed` 信息。

## 快速开始

1. 到 [Releases](https://github.com/sxx4042/workbuddy-codex-client/releases/latest) 下载 `WorkBuddy-Codex-1.0.2-beta.zip`，解压到普通目录（桌面或 `D:\WorkBuddy-Codex\`）。
2. 双击 `WorkBuddy-Codex.exe`（已登录 WorkBuddy 桌面版，或在控制台用「插件登录」网页授权）。
3. 控制台打开「Codex 模型管理」，勾选模型、选默认、点「应用」，重启 Codex 即可在模型选择器里看到 WorkBuddy 模型。

> 非官方项目，与腾讯、WorkBuddy、OpenAI 无关联。仅限个人自有账号本机互操作，严禁第三方账号汇聚、公网中转、转售。请遵守 WorkBuddy 服务条款，账号风险自负。exe 未购买代码签名证书，Windows 弹出「未知发布者」属正常提示。

> **派生声明**：本项目基于 [Ianzhyh/workbuddy-to-dsh](https://github.com/Ianzhyh/workbuddy-to-dsh) v1.31.3（MIT）修改打包。上游及所有参考来源的署名见 [NOTICE.md](NOTICE.md)，许可证见 [LICENSE](LICENSE)。

## 相对上游的改动

- **内置桥升级到 workbuddy-to-dsh 1.31.3**：修复国内版 WorkBuddy 5.13.2 对话后的 401 / 12153 吊销与自动退登，并带来多账号、会话心跳等上游修复
- **按账号地区隔离设备令牌与请求身份**：国内版 / 国际版 SDK 各用各的 channel 与产品版本，修复双版本并存时跨区取令牌导致 `401 / 12153 refresh token revoked`、桌面端自动退出的问题（客户端补丁，回归测试见 `tests/test-device-region.mjs`）
- **Codex 模型管理页面与接口**：勾选模型、设默认、应用/还原，改动前自动备份 Codex 配置
- **托盘账号切换，托盘启动/停止/重启/开机自启/检测更新**
- **模型目录被删后自动回填的修复**
- **8790 端口冲突修复**：客户端账号掉线（桥返回 503）或换账号后，控制台启动/重启桥不再报「端口 8790 已被另一个账号的桥占用」，而是先停掉旧桥再以当前账号启动（回归测试见 `tests/test-8790-fix.mjs`）
- **页问（Tabbit）控制台与模型网关接入、账号池**：保留本机客户端扩展控制台、模型网关与账号池能力
- **打包版专用的 Node 路径适配**：包括 `WorkBuddy-Codex\versions` 不被误判为会话级 Node 的修复；启动器程序信息显示版本 `1.0.2.0` / `1.0.2 Beta`

## 使用

从 Releases 下载最新版 zip 解压后双击 `WorkBuddy-Codex.exe`。**不要放在 DeepSeek Harness 等受文件沙箱限制的工作区里运行**；放到桌面或 `D:\WorkBuddy-Codex\`。详见包内 `使用说明.txt`（源码在 [docs/使用说明.txt](docs/使用说明.txt)）。

前提：已安装并登录 WorkBuddy 桌面版（或在控制台用「插件登录」网页授权）；已安装 Codex 并至少运行过一次。

## 版本说明

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| **1.0.2 Beta** | 2027-01-02 | 内置桥升级到 workbuddy-to-dsh 1.31.3：修复 WorkBuddy 5.13.2 国内版对话后 401 / 12153 吊销与自动退登，对齐官方设备令牌与会话心跳；保留双地区补丁、Codex 模型管理、托盘账号切换、8790 端口修复、Tabbit 控制台与模型网关、账号池等客户端改动 |
| **1.0.1 Beta** | 2026-12-24 | 修复双版本 WorkBuddy 并存时跨区取设备令牌导致 401/12153、桌面端自动退出；请求身份全部按账号地区隔离；新增地区回归测试；启动器显示版本并从带版本号的压缩包分发 |
| **Zero** | 2026-12-23 | 首个公开版本（原 tag `v1.27.2-client.1`，下载资产名未带版本号）：基于 workbuddy-to-dsh 1.27.2 的单文件打包客户端，含 Codex 模型管理、托盘账号切换、模型目录回填、8790 端口冲突修复 |

## 从源码构建

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\fetch-node.ps1   # 下载 Node v24.22.3 运行时到 runtime\（不进 git）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 -Version 1.0.2-beta
# 生成 payload.zip、dist\WorkBuddy-Codex.exe、dist\WorkBuddy-Codex-1.0.2-beta.zip、dist\SHA256SUMS.txt
node tests\test-8790-fix.mjs        # 回归测试：端口冲突与登出 503（7 场景）
node tests\test-device-region.mjs   # 回归测试：双地区 SDK / 设备令牌隔离（6 场景）
```

构建需要 Windows 自带的 .NET Framework `csc.exe`。`runtime/`、`dist/`、`payload.zip` 均被 `.gitignore` 排除，二进制只通过 GitHub Releases 分发。

## 仓库结构

```
app/                  桥、控制台、DSH 插件、共享库、托盘工具（上游源码 + 本机补丁）
src/WorkBuddyCodex.cs 单文件启动器（内嵌 payload.zip，解压到 %LOCALAPPDATA%\WorkBuddy-Codex）
tests/                回归测试（端口冲突、双地区设备令牌隔离）
docs/使用说明.txt      发行包内的用户文档
docs/RELEASE_NOTES_1.0.2-beta.md  当前版本的发布说明
scripts/              fetch-node.ps1（取运行时）、build.ps1（打包）
LICENSE / NOTICE.md   MIT 许可证与第三方来源署名
Node-LICENSE.txt      内置 Node.js 的 MIT 许可全文
```

## 安全与使用边界

- 桥与控制台只监听 `127.0.0.1`，凭据运行时从本机 WorkBuddy 客户端现取，仓库与发行包**不含任何账号、令牌或私有密钥**。
- 桥始终只读 WorkBuddy 登录文件；刷新只缓存在桥自己的数据目录，不会改写桌面端登录状态。
- 仅限个人自有账号的本机互操作；严禁第三方账号汇聚、代他人调用、公网中转、转售或托管服务。
- 不包含、不分发腾讯 / WorkBuddy 的客户端二进制、商标素材或私有密钥；请勿用于绕过付费、风控或访问控制。

## 许可

[MIT](LICENSE)。第三方组件与参考来源均为 MIT，署名与改动说明见 [NOTICE.md](NOTICE.md)。
