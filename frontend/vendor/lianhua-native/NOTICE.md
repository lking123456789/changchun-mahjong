# 莲花广麻原版前端移植

上游：https://github.com/BestGuo2020/lianhuaguangdongmahjong（master，2026-12-01 下载）
许可证原文：LICENSE。

本项目使用原版 MahjongTable3D.vue、PlayerSeat.vue、style.css、llmAnime 主题与本地美术资源。
入口为 frontend/js/lotus-native-entry.js；构建命令 npm run build:table。

定制：移除牌山绘制，以独立蛋区替代；适配三/四人座位、报听横牌、私有手牌可见性、同牌高亮。
对局协议、规则、准备/结算、所有玩家操作与手牌悬停/长按仍使用原长春麻将服务和交互模块。
未接入上游账号、积分持久化、在线平台或广东麻将引擎。
