# windows-web-vnc

给 Windows 机器装"浏览器里直接操控桌面"的远程控制：打开 `http://<机器IP>:6080/`，输入密码，就能点鼠标、打字、用软件。**访问的人不用装任何东西**，多人可以同时连同一个桌面。

组成：[TightVNC](https://www.tightvnc.com/) 服务端（只监听本机）+ [noVNC](https://github.com/novnc/noVNC) 网页客户端 + 一个 Node 写的 WebSocket 转发（`scripts/server.js`）。

## 快速开始

前提：管理员 PowerShell，已安装 Node.js。

```powershell
git clone https://github.com/shaoyunhao0107/windows-web-vnc.git
cd windows-web-vnc
powershell -ExecutionPolicy Bypass -File scripts\install.ps1      # 装完会打印访问地址和密码
node scripts\verify.js --password <密码>                          # 实测：取网页、真实登录、检查画面不是黑的
```

参数：`-Port 6080`、`-Password`（最多 8 位，不给就随机生成）、`-InstallDir`、`-TaskName`、`-SkipVncServer`（只重新部署网页部分）。

| 脚本 | 作用 |
|---|---|
| `scripts/install.ps1` | 一键安装，开机自启 |
| `scripts/verify.js` | 端到端验证 |
| `scripts/to-console.ps1` | 黑屏修复：把桌面从 RDP 会话挪到控制台（会断开当前 RDP） |
| `scripts/uninstall.ps1` | 卸载 |

## 作为 Claude Code skill 使用

```powershell
git clone https://github.com/shaoyunhao0107/windows-web-vnc.git "$env:USERPROFILE\.claude\skills\windows-web-vnc"
```

公网访问、黑屏原因、使用规则、踩坑清单见 [SKILL.md](SKILL.md)。

## 要知道的限制

- 多人看到的是**同一个桌面**，共用一套鼠标键盘。要每人一个独立桌面得用 RDP 多会话，不是这个方案。
- 连接是 HTTP 明文，VNC 密码最多 8 位。放到公网时，在云安全组里只放行 TCP 6080，并把来源限制为自己的 IP。
- 2026-11-25 在阿里云 ECS（Windows 10 Pro，Node 24，TightVNC 2.8.85，noVNC 1.7.0）上实测通过；Windows 11 / Server 和其他云没有测过。
