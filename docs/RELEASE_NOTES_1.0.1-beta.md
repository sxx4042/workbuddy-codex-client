# WorkBuddy Codex 1.0.1 Beta

发布日期：2026-12-24

这个版本修复了同时安装国内版 WorkBuddy 和国际版 WorkBuddy AI 时，使用客户端/桥接器会导致 WorkBuddy 桌面端自动退出登录的问题。

## 修复：两套 WorkBuddy 并存时设备令牌串区

**现象**：电脑上有 5.13.2 国内版与 5.12.5 国际版时，用桥调一次模型，桌面端就提示会话过期并退出，需要重新登录。桥日志会出现：

- `401 Authorization Required`
- `refresh failed ... 12153: refresh token failed: invalid_grant: refresh token revoked`

**根因**：旧版（Zero）的桥按「第一个发现的」Turing SDK 签发设备令牌，且部分账号刷新、目录、额度、搜索和登录请求仍使用固定地区身份。以本机为例，虽然当前登录的是国内账号，桥却从国际版 WorkBuddy AI 5.12.5 取了 `overseas / 400111` 的设备令牌，并沿用了国际版 UA/版本。上游判定设备身份与账号地区不一致并吊销 refresh token；桌面端看到会话失效后执行安全登出。

**1.0.1 Beta 的改动**：

- 设备令牌 SDK 按当前账号地区发现：国内账号只用 `domestic / 109144`，国际账号只用 `overseas / 400111`；明确要求地区时，发现阶段就会拒绝另一地区的 SDK，显式指定的 SDK 目录也不例外。
- 每个地区各自持有一个设备令牌提供器，只预热/刷新当前账号地区；切换账号时暂停旧地区，避免后台继续用另一地区身份取令牌。
- 刷新令牌、模型目录、额度、搜索、登录、请求 UA/版本等路径全部传入账号地区，不再回落到固定的国际版身份或第一个 SDK。
- 新增 `tests/test-device-region.mjs`：用隔离的临时目录模拟两套安装，覆盖国内/国际账号交叉首选 SDK、显式 SDK 地区错误必须拒绝、未指定地区的兼容行为、provider 传入的 `TURING_CHANNEL_ID / TURING_PRODUCT_NAME / TURING_PRODUCT_VERSION`，以及地区暂停与恢复，共 6 个场景。
- 启动器程序信息更新为 `1.0.1.0` / `1.0.1 Beta`；发行压缩包改为带版本号的 `WorkBuddy-Codex-1.0.1-beta.zip`，构建脚本支持 `-Version`。

修复仍然遵守原来的边界：桥只读取本机 WorkBuddy 登录文件，refresh token 只缓存在桥自己的目录，不会往桌面端登录文件写入任何内容。

## 验证

- `node --check`：两个修改后的桥文件通过。
- `tests/test-8790-fix.mjs`：7/7 通过（旧版端口冲突/登出 503 修复无回归）。
- `tests/test-device-region.mjs`：6/6 通过。
- 在同时安装 WorkBuddy 5.13.2（国内）和 WorkBuddy AI 5.12.5（国际）的本机实测：新桥恢复后国内账号连续请求均为 `200`，未再报 12153，也没有再触发桌面端登出。
- 产物校验：启动器版本资源为 `1.0.1.0 / 1.0.1 Beta`；exe 内嵌的 `payload.zip` 与构建源哈希一致；压缩包内使用说明与仓库文档一致；SHA-256 见下。

## 升级提示

1. 从本 Release 下载 `WorkBuddy-Codex-1.0.1-beta.zip`，解压到桌面或 `D:\WorkBuddy-Codex\` 等普通目录。
2. 如果旧版还在托盘里运行，先右键「退出托盘」；再启动新的 `WorkBuddy-Codex.exe`（新版本会解压到独立的 `versions\45c3d8f4d5ff43de` 目录）。
3. 旧会话若已被上游吊销，重新登录一次 WorkBuddy 桌面版即可；不要因反复出现 12153 就连续重新登录。
4. 如需确认地区：查看 `%LOCALAPPDATA%\WorkBuddy-Codex\versions\45c3d8f4d5ff43de\app\bridge\bridge.log`（或你实际运行版本目录下）的 `device token ready`。国内账号应为 `channel=109144 variant=domestic`；国际账号应为 `channel=400111 variant=overseas`。

## 发布物与校验值（SHA-256）

| 文件 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `WorkBuddy-Codex-1.0.1-beta.zip` | 36,760,818 | `1a3a87c4a593de8e641d36470740804148eab0197f466d5396f3641563b2e634` |
| `WorkBuddy-Codex.exe`（包内/构建产物） | 36,999,680 | `575fe94de315307ec6bcd07b0ef00e40f21d107035fb387d636f416c69cc3433` |

压缩包内容：`WorkBuddy-Codex.exe`、`使用说明.txt`。完整校验文本见 Release 附件 `SHA256SUMS.txt`。内嵌 payload 为 `45c3d8f4d5ff43decda25da95e95b2fc35d038bd71c27fe4afd5bded9924f53f`（共 114 个条目：app 源码 112 + `runtime/node.exe` v24.22.3 + Node 许可）。仓库与发行包不含任何账号、令牌或私有密钥。

## 旧版：Zero

之前那个没有单独版本号的首个公开版本现在称为 **Zero**（原 tag `v1.27.2-client.1`、原资产 `WorkBuddy-Codex-client.zip` 保持不变，仍可下载）。1.0.1 Beta 保留了 Zero 的全部功能与修复，并在此基础上修复了双版本并存时的地区身份问题。

- 完整说明与截图：[README](https://github.com/sxx4042/workbuddy-codex-client#readme)
- 用户文档：[docs/使用说明.txt](https://github.com/sxx4042/workbuddy-codex-client/blob/main/docs/使用说明.txt)
- 本项目基于 [Ianzhyh/workbuddy-to-dsh](https://github.com/Ianzhyh/workbuddy-to-dsh) v1.27.2，非官方项目，与腾讯/WorkBuddy/OpenAI 无关联。
