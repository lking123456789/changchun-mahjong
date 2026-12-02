# 用 Android 手机作为麻将服务器

适用：已安装 Termux 的 Android 手机，其他玩家与手机连接同一 Wi-Fi。
使用 Termux 官方 PRoot-Distro 的 Debian 环境，不需要 root 或 Docker。

## 首次安装

在 Termux 输入：

```sh
pkg update
pkg install -y git
git clone https://github.com/lking123456789/changchun-mahjong.git
cd changchun-mahjong
bash scripts/termux-install.sh
```

已有项目时，进入项目目录执行 `git pull --ff-only` 后再运行安装脚本，不要重复 clone。
安装会下载 Debian 和 Python 依赖。前端构建已包含在仓库，无需在手机安装 Node.js。

## 每次启动

从 Android 设置 → 当前 Wi-Fi → 网络详情中找到**手机本身的 IP 地址**，不是电脑 IP 或路由器地址。

```sh
cd ~/changchun-mahjong
bash scripts/termux-start.sh
```

按提示输入手机 IP。Android 部分版本禁止程序读取网卡列表，所以提供手动 IP 入口；
服务会验证该地址确实能绑定到本机，只监听此地址。启动后显示访问链接并尝试打开浏览器。
若未自动打开，在手机浏览器输入显示的链接；其他玩家也用同一链接。

也可直接传入地址，例如 `bash scripts/termux-start.sh 192.168.1.50`。
换 Wi-Fi 后使用新地址重新启动。不要使用电脑以前的地址。

## 使用与停止

### 桌面一键启动

安装与 Termux **同来源**的 Termux:Widget（F-Droid 版搭配 F-Droid，GitHub 版搭配 GitHub）。
官方说明：https://github.com/termux/termux-widget

在 Termux 中执行一次：

```sh
cd ~/changchun-mahjong
git pull --ff-only
bash scripts/termux-shortcut.sh
```

长按手机桌面空白处 → 添加小组件 → Termux:Widget，放好后点击里面的“长春麻将”。
如未出现，点组件刷新按钮。首次启动输入手机 IP，之后会记住；换网络导致旧 IP 无法绑定时再提示输入。
该按钮会打开 Termux 启动服务器，并在服务就绪后尝试打开浏览器。
这里只保存 IP 偏好，不保存房间或战绩。

- Termux 保持运行，可切到浏览器。启动期间脚本申请唤醒锁，退出时释放。
- 在系统的 Termux 电池设置中允许后台运行；不要从最近任务中清掉它。
- `Ctrl+C` 停止服务。强制关闭 Termux、手机重启或后台被系统终止也会停止服务。
- 房间和成绩仍只在内存，服务结束后清空；不会保存到手机磁盘。
- 同一 Wi-Fi 若启用了客户端隔离，其他设备可能无法连接。

本机未连接 Android 测试设备；脚本已做代码检查，首次安装仍需在实际手机验证。

参考：https://github.com/termux/proot-distro
