# WorkBuddy Codex 客户端 — 把 WorkBuddy 积分接入 Codex

**在 Codex 里使用你自己 WorkBuddy 账号的积分/额度。** Windows 单文件 exe，免装 Node.js、免装 DSH，双击运行，在图形化页面里勾选模型、设默认、一键应用到 Codex（桌面版和 CLI 都可以）。

当前版本：**1.0.1 Beta**（2026-12-24）

`WorkBuddy` `Codex` `CodeBuddy` `OpenAI 兼容接口` `Responses API` `本地桥` `Windows 单文件`

![客户端接入：一键把 WorkBuddy 模型写入 Codex 配置](docs/screenshot-client-access.png)

![可用模型：60 个模型目录、倍率与上下文一览](docs/screenshot-models.png)

## 它解决什么问题

WorkBuddy 的模型额度只能在 WorkBuddy 自己的界面里用，Codex 用不了。这个客户端在本机起一个回环桥（127.0.0.1:8790，OpenAI 兼容接口），把你自己账号的模型接进 Codex 的模型选择器，调用时照常扣你自己的 WorkBuddy 积分。

适合：已经有 WorkBuddy 账号、想在 Codex 里用 DeepSeek / GLM / Kimi / MiniMax 等模型，又不想装 Node.js、不想手改 config.toml 的 Windows 用户。

## 1.0.1 Beta 更新：同时装着国内版和国际版，也不再串区掉登录

**症状**：电脑上同时安装国内版 WorkBuddy 和国际版 WorkBuddy AI 时，用客户端/桥调一次模型，WorkBuddy 桌面端就被登出，需要重新扫码。桥日志里会出现 `401`、`12153: refresh token failed: invalid_grant: refresh token revoked`，随后桌面端记录 `session_expired`。

**根因**：旧版按「第一个找到的」选择 Turing 设备令牌 SDK。两份客户端并存时，国内账号可能拿到国际版的 SDK 和设备令牌（或反过来）；桥后续的刷新、模型目录、额度、搜索请求也沿用了错误的地区身份。上游发现设备与地区身份不一致后吊销会话，桌面端随即掉线。

**修复**：

- 按当前账号的登录地区，分别选择国内版（channel `109144`）或国际版（channel `400111`）的 SDK；跨区的 SDK 被拒绝，显式配置了错误地区也不会静默回退。
- 设备令牌按地区独立预热、刷新和暂停；切换账号时停用旧地区，刷新令牌、请求目录/额度/搜索/登录以及身份请求头全部按该账号所在地区取值。
- 新增 `tests/test-device-region.mjs`（6 个场景），并把构建产物改为带版本号的文件名，旧包仍可下载。

已在同时安装国内版 WorkBuddy 5.13.2 和 WorkBuddy AI 5.12.5 的本机验证：修复后国内账号的连续请求均为 `200`，新的刷新不再报 12153，未再出现使用桥即登出的情况。修复只改客户端选 SDK 与请求身份的逻辑，**不会回写你的 WorkBuddy 登录文件**。

> 升级后如果仍遇到 12153：先重启托盘服务让新桥生效，并确认日志里的 `device token ready` 显示的是当前账号地区的 `channel` / `variant`。上游已经吊销旧会话时仍需要重新登录一次；不要因此反复登录，否则可能继续触发风控。

## 快速开始

1. 到 [Releases](https://github.com/sxx4042/workbuddy-codex-client/releases/latest) 下载 `WorkBuddy-Codex-1.0.1-beta.zip`，解压到普通目录（桌面或 `D:\WorkBuddy-Codex\`）。
2. 双击 `WorkBuddy-Codex.exe`（已登录 WorkBuddy 桌面版，或在控制台用插件登录授权）。
3. 控制台打开「Codex 模型管理」，勾选模型、选默认、点「应用」，重启 Codex 即可在模型选择器里看到 WorkBuddy 模型。

> 非官方项目，与腾讯、WorkBuddy、OpenAI 无关联。仅限个人自有账号本机互操作，严禁第三方账号汇聚、公网中转、转售。请遵守 WorkBuddy 服务条款，账号风险自负。exe 未购买代码签名证书，Windows 弹出「未知发布者」属正常提示。

> **派生声明**：本项目基于 [Ianzhyh/workbuddy-to-dsh](https://github.com/Ianzhyh/workbuddy-to-dsh) v1.27.2（MIT）修改打包。上游及所有参考来源的署名见 [NOTICE.md](NOTICE.md)，许可证见 [LICENSE](LICENSE)。

## 相对上游的改动

- **按账号地区隔离设备令牌与请求身份**：国内版 / 国际版 SDK 各用各的 channel 与产品版本，修复双版本并存时 `401 / 12153 refresh token revoked` 导致桌面端自动退出的问题（回归测试见 `tests/test-device-region.mjs`）
- Codex 模型管理页面与接口（勾选模型、设默认、应用/还原，改动前自动备份 Codex 配置）
- 托盘账号切换、托盘启动/停止/重启/开机自启/检测更新
- 模型目录被删后自动回填的修复
- **8790 端口冲突修复**：客户端账号掉线（桥返回 503）或换账号后，控制台启动/重启桥不再报「端口 8790 已被另一个账号的桥占用」，而是先停掉旧桥再以当前账号启动（回归测试见 `tests/test-8790-fix.mjs`）
- 打包版专用的 Node 路径适配与单文件启动器（`src/WorkBuddyCodex.cs`，程序信息显示版本 `1.0.1.0` / `1.0.1 Beta`）

## 使用

从 Releases 下载最新版 zip 解压后双击 `WorkBuddy-Codex.exe`。**不要放在 DeepSeek Harness 等受文件沙箱限制的工作区里运行**；放到桌面或 `D:\WorkBuddy-Codex\`。详见包内 `使用说明.txt`（源码在 [docs/使用说明.txt](docs/使用说明.txt)）。

前提：已安装并登录 WorkBuddy 桌面版（或在控制台用「插件登录」网页授权）；已安装 Codex 并至少运行过一次。

## 版本说明

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| **1.0.1 Beta** | 2026-12-24 | 修复双版本 WorkBuddy 并存时跨区取设备令牌导致 401/12153、桌面端自动退出；请求身份全部按账号地区隔离；新增地区回归测试；启动器显示版本并从带版本号的压缩包分发 |
| **Zero** | 2026-12-23 | 首个公开版本（原 tag `v1.27.2-client.1`，下载资产名未带版本号）：基于 workbuddy-to-dsh 1.27.2 的单文件打包客户端，含 Codex 模型管理、托盘账号切换、模型目录回填、8790 端口冲突修复 |

## 从源码构建

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\fetch-node.ps1   # 下载 Node v24.22.3 运行时到 runtime\（不进 git）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1        # 生成 payload.zip、dist\WorkBuddy-Codex.exe、WorkBuddy-Codex-1.0.1-beta.zip、SHA256SUMS.txt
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
