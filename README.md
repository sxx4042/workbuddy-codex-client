# WorkBuddy Codex 客户端 — 把 WorkBuddy 积分接入 Codex

**在 Codex 里使用你自己 WorkBuddy 账号的积分/额度。** Windows 单文件 exe，免装 Node.js、免装 DSH，双击运行，在图形化页面里勾选模型、设默认、一键应用到 Codex（桌面版和 CLI 都可以）。

`WorkBuddy` `Codex` `CodeBuddy` `OpenAI 兼容接口` `Responses API` `本地桥` `Windows 单文件`

![客户端接入：一键把 WorkBuddy 模型写入 Codex 配置](docs/screenshot-client-access.png)

![可用模型：60 个模型目录、倍率与上下文一览](docs/screenshot-models.png)

## 它解决什么问题

WorkBuddy 的模型额度只能在 WorkBuddy 自己的界面里用，Codex 用不了。这个客户端在本机起一个回环桥（127.0.0.1:8790，OpenAI 兼容接口），把你自己账号的模型接进 Codex 的模型选择器，调用时照常扣你自己的 WorkBuddy 积分。

适合：已经有 WorkBuddy 账号、想在 Codex 里用 DeepSeek / GLM / Kimi / MiniMax 等模型，又不想装 Node.js、不想手改 config.toml 的 Windows 用户。

## 快速开始

1. 到 Releases 下载 `WorkBuddy-Codex-客户端.zip`，解压到普通目录（桌面或 D:\WorkBuddy-Codex\）。
2. 双击 `WorkBuddy-Codex.exe`（已登录 WorkBuddy 桌面版，或在控制台用插件登录授权）。
3. 控制台打开「Codex 模型管理」，勾选模型、选默认、点「应用」，重启 Codex 即可在模型选择器里看到 WorkBuddy 模型。

> 非官方项目，与腾讯、WorkBuddy、OpenAI 无关联。仅限个人自有账号本机互操作，严禁第三方账号汇聚、公网中转、转售。请遵守 WorkBuddy 服务条款，账号风险自负。exe 未购买代码签名证书，Windows 弹出「未知发布者」属正常提示。

> **派生声明**：本项目基于 [Ianzhyh/workbuddy-to-dsh](https://github.com/Ianzhyh/workbuddy-to-dsh) v1.27.2（MIT）修改打包。上游及所有参考来源的署名见 [NOTICE.md](NOTICE.md)，许可证见 [LICENSE](LICENSE)。

## 相对上游的改动

- Codex 模型管理页面与接口（勾选模型、设默认、应用/还原，改动前自动备份 Codex 配置）
- 托盘账号切换、托盘启动/停止/重启/开机自启/检测更新
- 模型目录被删后自动回填的修复
- **8790 端口冲突修复**：客户端账号掉线（桥返回 503）或换账号后，控制台启动/重启桥不再报「端口 8790 已被另一个账号的桥占用」，而是先停掉旧桥再以当前账号启动（回归测试见 `tests/test-8790-fix.mjs`）
- 打包版专用的 Node 路径适配与单文件启动器（`src/WorkBuddyCodex.cs`）

## 使用

从 Releases 下载 `WorkBuddy-Codex-客户端.zip`，解压到**普通目录**（桌面或 `D:\WorkBuddy-Codex\` 等，不要放在 DeepSeek Harness 工作区里），双击 `WorkBuddy-Codex.exe`。详见包内 `使用说明.txt`（源码在 [docs/使用说明.txt](docs/使用说明.txt)）。

前提：已安装并登录 WorkBuddy 桌面版（或在控制台用「插件登录」网页授权）；已安装 Codex 并至少运行过一次。

## 从源码构建

```powershell
pwsh -File scripts\fetch-node.ps1   # 下载 Node v24.22.3 运行时到 runtime\（不进 git）
pwsh -File scripts\build.ps1        # 生成 payload.zip、dist\WorkBuddy-Codex.exe、发行 zip 与 SHA256SUMS
node tests\test-8790-fix.mjs        # 回归测试（7 场景）
```

构建需要 Windows 自带的 .NET Framework `csc.exe`。`runtime/`、`dist/`、`payload.zip` 均被 `.gitignore` 排除，二进制只通过 Releases 分发。

## 仓库结构

```
app/                  桥、控制台、DSH 插件、共享库、托盘工具（上游源码 + 本机补丁）
src/WorkBuddyCodex.cs 单文件启动器（内嵌 payload.zip，解压到 %LOCALAPPDATA%\WorkBuddy-Codex）
tests/                回归测试
docs/使用说明.txt      发行包内的用户文档
scripts/              fetch-node.ps1（取运行时）、build.ps1（打包）
LICENSE / NOTICE.md   MIT 许可证与第三方来源署名
Node-LICENSE.txt      内置 Node.js 的 MIT 许可全文
```

## 安全与使用边界

- 桥与控制台只监听 `127.0.0.1`，凭据运行时从本机 WorkBuddy 客户端现取，仓库与发行包**不含任何账号、令牌或私有密钥**。
- 仅限个人自有账号的本机互操作；严禁第三方账号汇聚、代他人调用、公网中转、转售或托管服务。
- 不包含、不分发腾讯 / WorkBuddy 的客户端二进制、商标素材或私有密钥；请勿用于绕过付费、风控或访问控制。

## 许可

[MIT](LICENSE)。第三方组件与参考来源均为 MIT，署名与改动说明见 [NOTICE.md](NOTICE.md)。
