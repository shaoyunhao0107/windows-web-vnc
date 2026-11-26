---
name: windows-web-vnc
description: 给 Windows 机器（尤其是阿里云 ECS 等云服务器）装"浏览器里直接操控桌面"的远程控制：TightVNC 服务端 + noVNC 网页客户端 + Node 写的 WebSocket 转发，访问端打开网址输密码即可，不用装任何软件，多人可同时连同一个桌面。包含一键安装、端到端验证、黑屏修复、卸载四个脚本，以及公网 IP 查询、安全组放行、Clash 代理下测试不准等踩坑结论。只要用户提到 网页版远程桌面、浏览器远程控制 Windows、noVNC、TightVNC、VNC 黑屏、web VNC、easyvnc 类工具、不装客户端远程操作电脑、多人同时远程同一台 Windows、给服务器装 VNC，或者要排查这套东西连不上/黑屏/要改密码改端口，都先读这个 skill，不要从头重新选型和摸索。
---

# Windows 网页版远程桌面（TightVNC + noVNC）

目标：让任何人用浏览器打开 `http://<机器IP>:6080/`，输入一个密码，就能看到并操作这台 Windows 的桌面（点鼠标、打字、开浏览器、用软件）。访问的人不用装东西。

> 2026-11-25 在阿里云 ECS（Windows 10 Pro 19045，Node 24，TightVNC 2.8.85，noVNC 1.7.0）上实测通过，公网访问、三人同连、黑屏修复都走过一遍。

## 先对齐预期（装之前跟用户说清楚）

- **多人连进来看到的是同一个桌面**，共用一套鼠标键盘，同时操作会互相抢。这是 VNC 的特性。
- 要"每人一个独立桌面"，VNC 做不到，得走 RDP 多会话（Windows Server + RDS，或 Thinstuff / TSplus / RDP Wrapper）。用户要的是这个时，不要装本 skill 的方案。
- 画面流畅度够日常点网页、用软件，看视频会卡。
- 连接是不加密的 HTTP，VNC 密码最多 8 位。暴露到公网时要在安全组里限制来源 IP。

## 结构

```
浏览器 ──HTTP/WebSocket──> server.js (0.0.0.0:6080, 计划任务, LOCAL SERVICE)
                               └──TCP──> TightVNC 服务 (127.0.0.1:5900, 仅本机)
```

- TightVNC 只监听本机，外面连不到 5900，唯一入口是 6080。
- `scripts/server.js` 既发 noVNC 的网页文件，也把 WebSocket 转成 TCP。它自带：路径穿越拦截、只允许本站页面发起连接、每个 IP 每分钟最多 12 次连接（每次连接就是一次猜密码的机会）、最多 10 人同时在线。
- 为什么不用 websockify：它要 Python，这类机器上通常没有；Node 一般已经有。为什么不用 Guacamole：要 Docker/Linux，在一台 Windows 上太重。

## 安装

前提：管理员 PowerShell；有 Node.js（`node`、`npm`）；能访问 tightvnc.com 和 github.com。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
# 可选参数：-Port 6080  -Password abc12345（不给就随机生成 8 位）  -InstallDir  -TaskName
#           -SkipVncServer（只重新部署网页部分）
```

脚本做的事：

1. 下载 TightVNC 安装包，**校验数字签名是 GlavSoft** 才继续，静默安装成系统服务，只监听本机、必须密码、允许多人共享。
2. 写三个安装包不支持的注册表项（`HKLM:\SOFTWARE\TightVNC\Server`）：`ConnectToRdp=0`、`UseD3D=0`、`UseMirrorDriver=0`，原因见下面"黑屏"。
3. 下载 noVNC，把 `app/ core/ vendor/ vnc.html` 部署到 `C:\Program Files\noVNC-web\novnc`，写 `defaults.json`（自动连接、画面自适应、断线重连）。
4. `npm install ws`，注册开机自启的计划任务 `noVNC-web`，以 `LOCAL SERVICE` 低权限账号运行。
5. 打印访问地址和密码。**密码只在这时显示一次，要原样转告用户。**

装在 `Program Files` 下是有意的：普通用户改不了那个目录，否则任何本地账号都能改掉一个开机自动运行的脚本。

TightVNC 已经装过时，脚本不会重装也不会改密码，只重新部署网页部分。

## 验证（装完必跑）

```powershell
node scripts\verify.js --password <密码>                       # 本机
node scripts\verify.js --host <内网IP> --password <密码>        # 走网卡地址再测一遍
```

它走的是浏览器同一条路：取网页 → 通过 WebSocket 真实登录 VNC → 抓一帧画面看是不是黑的。5 项全 `PASS`、退出码 0 才算装好。它没有自己的依赖，用的是安装目录里的 `ws` 和 noVNC 自带的 DES（Node 新版本已经去掉了 DES，所以不能用 `crypto`）。

这个脚本验证不了的：浏览器里真实的画面和点击手感。这一步要请用户自己打开网页确认，汇报时如实说明。

## 公网访问

1. **查公网 IP**。阿里云 ECS 上问元数据服务最准：

   ```powershell
   curl.exe -s -m 5 --noproxy '*' --interface <内网IP> http://100.100.100.200/latest/meta-data/eipv4
   ```

   弹性公网 IP 在 `eipv4`，固定公网 IP 在 `public-ipv4`，其中一个会返回 404，两个都试。直接用 PowerShell 的 `Invoke-WebRequest` 可能被代理软件截走而查不到。
2. **让用户去放行端口**（这一步只能用户在云控制台做）：安全组 → 入方向 → TCP → 端口 `6080/6080` → 授权对象填使用者的公网 IP。不要建议放行 5900，VNC 只监听本机，放了也连不上。
   正在连接这台机器其他服务的来源 IP 可以作为参考：`Get-NetTCPConnection -State Established -LocalPort <已开放的端口>`。
3. **放行后的测试**：用实际的网页请求判断，并拿一个已知能通的端口做对照。

   ```powershell
   curl.exe -s -m 8 -o NUL -w "%{http_code}\n" http://<公网IP>:6080/vnc.html     # 200 = 通
   ```

   机器上开着 Clash/TUN 类代理时，**单纯的端口探测（TCP 连接测试、Test-NetConnection）全都显示"开放"，包括根本没监听的端口**，因为代理在本地就把连接接下了。所以只看 HTTP 返回码，不看端口是否"连得上"。
   Windows 防火墙开着的话，还要加一条入站规则放行 6080。

## 黑屏

现象：能连上、密码也对，但画面全黑。

原因：Windows 桌面如果活在 RDP（远程桌面）会话里，只有 RDP 客户端窗口开着且没最小化时才会绘制。窗口一最小化或关掉，这个会话就没有画面，任何抓屏方式都是黑的或直接报"句柄无效"。

修法：让桌面待在机器自己的控制台上，VNC 固定抓控制台（安装脚本已设 `ConnectToRdp=0`）。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\to-console.ps1
```

它用 `tscon` 把已登录的 RDP 会话挪到控制台。**会断开用户当前的 RDP 窗口**（程序都还在运行），执行前先告诉用户。之后再跑 `verify.js` 确认"screen is not black"。

判断时注意：VNC 回的**第一帧经常是全黑的空缓冲**，要再要一两帧才是真画面。只看第一帧会误判成黑屏，`verify.js` 已经处理了这一点。

## 交付时告诉用户的使用规则

- 以后用浏览器操作，不要再开 RDP。有人用 RDP 登录，桌面就被 RDP 抢走，网页里只剩锁屏界面；在网页里输入 Windows 密码登录就能抢回来，RDP 那边会断开。
- 机器重启后，网页里先看到 Windows 登录界面，输入 Windows 密码登录即可。服务本身开机自启，不用管。
- 云服务器控制台默认分辨率常是 1024×768：在网页里的桌面上右键 → 显示设置，改成 1920×1080。
- 改 VNC 密码：开始菜单里的 "TightVNC Service - Offline Configuration"，改 Primary password。

## 卸载

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1            # 全部移除
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1 -KeepVncServer
```

卸载会让正在用的人断开，属于用户明确要求才做的操作。卸完提醒用户把安全组里的 6080 规则删掉。

## 其他踩坑

- **`.ps1` 里不要写中文**。Windows PowerShell 5.1 把没有 BOM 的脚本按系统编码读，中文注释会让脚本解析出错。本 skill 的脚本全是 ASCII，改的时候保持。
- **MSI 的详细日志（`/l*v`）会把 VNC 密码明文写进去**。安装脚本故意不写日志；手动装时写了日志要删掉。
- **Claude 自己可能跑在 0 号会话（服务会话）里**，碰不到用户的桌面：截图、改分辨率这类操作直接执行会失败。需要时注册一个一次性的计划任务，用 `New-ScheduledTaskPrincipal -UserId <登录用户> -LogonType Interactive` 让它在用户的桌面会话里跑，结果写到文件里再读回来，用完删掉任务。
- **排查黑屏时关掉 Direct3D 抓屏没有用**，那不是原因；`UseD3D=0` 只是为了在没有显卡的云主机上稳定走 GDI。
- 可用分辨率用 `Get-CimInstance CIM_VideoControllerResolution` 查。

## 没有实测过的部分

- 安装脚本里装 TightVNC 的那一段没有以脚本形式跑过；它用的参数和手动安装成功时完全相同，脚本的其余部分（网页部署、计划任务、卸载）以测试实例跑通过。
- 改 VNC 端口（`-VncPort`，对应安装包参数 `SET_RFBPORT`）。
- Windows 11、Windows Server，以及阿里云以外的云（查公网 IP 的方式会不同）。

遇到这些情况照常执行，但每一步都用 `verify.js` 确认，不要假定能成。
