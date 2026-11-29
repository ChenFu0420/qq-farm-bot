# QQ 农场多账号挂机 + Web 面板

基于 Node.js 的 QQ 农场自动化工具，提供多账号挂机、农场/牧场与好友自动化、独立图鉴与藏品、活动中心、商城、数据分析和 Web 控制面板。QQ 与微信两端独立维护版本配置和 TSDK/WASM。

> [!IMPORTANT]
> 首次启动会创建默认管理员 `admin` / `admin`，Web 面板默认端口为 `3007`。对外部署后请立即修改密码，并避免将未加防护的管理端口直接暴露到公网。

## 功能概览

### 账号与登录

- 游戏账号可无限添加并独立运行，每个账号可单独配置种植、牧场、好友、自动化和执行间隔策略
- 支持抓包 Code 登录、微信扫码登录和 QQ 扫码登录
- 支持账号启停、状态监控、实时日志和离线多渠道提醒
- Web 面板只保留一个超级管理员，不提供注册、普通用户和租户隔离

### 农场与牧场自动化

- 自动收获、种植、浇水、除草、除虫、铲除和土地升级
- 自动施肥、多季作物补肥、指定土地类型施肥和化肥自动购买
- 牧场自动化：生产、收获、补栏、牧草与罐头喂养、清理、集市兑换与好友牧场巡查
- 支持一键务农、一键种植、一键收获、一键铲除和一键全收等面板操作
- 支持多种种植策略、背包种子优先级、作物黑名单和执行间隔配置
- 汇总任务、免费礼包、分享奖励、会员礼包、月卡礼包、图鉴奖励与限时活动每日福利，并按天自动处理支持的领取项

### 图鉴与藏品

- 在“个人 → 图鉴”中查看作物图鉴、超变图鉴和牧场图鉴的等级、进度及收藏状态
- 超变图鉴依据 `Illustrated.json` 的 `param` 和 `type` 字段区分黄金果实、活动果实与装扮果实
- 超变属性弹窗顶部汇总当前生效加成，等级列表展示属性名称、触发概率或数量，以及已达成状态或所需进度

### 好友互动

- 自动访问好友、偷菜、帮忙浇水、除草除虫及放草放虫
- 支持好友黑名单、安静时段和互动经验上限
- 支持已知好友 GID 的批量维护、同步参数和互动记录查询
- 好友巡查合并为单次访问：每位好友只进一次农场，一次做完帮忙、偷菜和捣乱
- 好友上场宠物按天缓存，“护主犬经验满仍帮忙”无需每轮试探

### 背包与交易

- 查看背包，使用、出售或批量出售物品
- 根据游戏配置判断活动区间外、活动结束后和道具过期后的物品可售状态
- 查看神秘商人活动商品及购买状态，支持自动购买与到货通知
- 浏览游戏商城商品、价格、折扣和限购信息，并执行购买
- 查询种子、果实、道具和作物收益数据

### 活动中心

- 通过活动列表协议统一展示当前活动和已结束活动，支持开启「自动领取限时活动福利」每日自动领种、分享与领奖
- 以薯换福：每日领取红薯种子与店铺分享抬价，支持好友铺子比价扫描、蜜薯售卖、福气币商店兑换及铺子分红领取
- 故友重逢：查看可召回与已召回故友列表、回归经验加成状态，一键或自动领取召回奖励与回归专属礼包
- 牧歌初启：兴牧庆典、牧友同行、成长手册与牧场人格测试
- 奶茶热销中 / 快乐不独享 / 秋日心愿 / 萌宠日记：支持对应活动任务、制作、兑换与奖励领取
- 千星游记 / 观星礼录 / 星砂商店 / 节令活动 / 鹊桥寄情 / 雨落成诗：支持赛季通行证、星座点亮、节令与天气瓶等玩法
- 活动快照请求采用串行和重复请求合并，避免登录或切换账号时占满游戏网关请求队列

### Web 控制面板

- 概览、个人、牧场、活动、好友、分析、神秘商人、游戏商城和设置页面
- Socket.IO 实时状态与日志，全局使用单一暖白液态玻璃界面
- PC 端使用固定侧栏，移动端使用顶部栏和底部导航，并针对常用操作完成响应式适配
- 设置页统一管理游戏账号、自动化策略、运行环境、管理员密码和下线提醒
- 在「系统设置 → 通知设置」中可同时启用多个推送渠道、单独测试各渠道，并设置离线自动清理时间

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 后端 | Node.js 20、Express 4、Socket.IO 4、TypeScript 5.9 |
| 前端 | Vue 3.5、Naive UI 2、Vue Router 5、Pinia 3、Vite 7、UnoCSS 66 |
| 工程 | pnpm 10.30.2、ESLint 9、Docker Compose |
| 协议 | WebSocket、Protocol Buffers、TSDK WASM |

## 快速开始

### 环境要求

| 运行方式 | 要求 |
| --- | --- |
| 源码运行 | Node.js 20.19+、pnpm 10+ |
| Docker | Docker 20+、Docker Compose 2+、Node 20.19.6（镜像内置） |
| 二进制发布版 | 无需安装 Node.js |

推荐通过 Corepack 启用项目指定版本的 pnpm：

```bash
corepack enable
pnpm --version
```

### 源码运行

Windows、Linux 和 macOS 均可使用以下方式：

```bash
git clone https://github.com/ChenFu0420/qq-farm-bot.git
cd qq-farm-bot
pnpm install
pnpm dev
```

`pnpm dev` 会先构建前端，再启动后端服务。启动后访问：

- 本机：`http://localhost:3007`
- 局域网：`http://<服务器 IP>:3007`

如需分别启动开发服务：

```bash
# 终端 1：Vite 前端开发服务
pnpm dev:web

# 终端 2：后端开发服务
pnpm dev:core
```

只运行 `pnpm dev:core` 并由后端托管页面时，应先执行一次 `pnpm build:web`。

### Linux 后台脚本

```bash
git clone https://github.com/ChenFu0420/qq-farm-bot.git
cd qq-farm-bot
corepack enable
bash start.sh
bash status.sh
```

源码部署通过 `bash start.sh` 启动后，可以在「设置 → 系统设置 → 版本更新」检查当前分支，选择「仅拉取代码」或「拉取并更新」。

| 操作 | 命令 | 对在线账号的影响 |
| --- | --- | --- |
| 拉取代码并在线更新 | `git pull --ff-only` 后运行 `bash update.sh all`（直接运行 `bash update.sh` 等效） | 先构建候选版本，再替换后端并切换前端。宿主保持连接，后端接回原会话 |
| 单独更新前端 | `bash update.sh web` | 切换页面入口，并继续提供上一版的静态资源 |
| 单独更新后端 | `bash update.sh backend` | 管理面板与业务操作短暂停顿，宿主继续发送心跳 |
| 查看会话状态 | `bash status.sh --json` | 可对照更新前后的 `sessionId`、`heartbeatReplies` 和 `backendInstanceId` |
| 配套回退前后端 | `bash rollback.sh all` | 切换到上一后端及其配套前端，会话宿主继续维持游戏连接 |
| 暂停和恢复后端 | `bash stop.sh backend`，然后 `bash start.sh` | 已在线的账号由宿主保活，后端启动后继续使用原会话 |
| 停止全部服务 | `bash stop.sh all` | 关闭游戏连接。下次启动后需重新登录 |

### Docker Compose

```bash
git clone https://github.com/ChenFu0420/qq-farm-bot.git
cd qq-farm-bot
docker compose up -d --build

# 更新前端与后端，并保留正在运行的会话宿主
docker compose build qq-farm-bot
docker compose up -d --no-deps qq-farm-bot

# 查看状态和日志
docker compose ps
docker compose logs -f

# 停止并移除容器
docker compose down
```

默认访问 `http://<服务器 IP>:3007`。修改根目录 `.env` 中的 `PORT` 后，可调整宿主机映射端口。Docker 数据保存在 `qq-farm-data` 和 `qq-farm-logs` 命名卷中，执行 `docker compose down` 不会删除这些卷。

### 二进制发布版

可从 [Releases](https://github.com/ChenFu0420/qq-farm-bot/releases) 下载对应平台文件，也可以自行构建：

```bash
pnpm install
pnpm package:release
```

Windows x64、Linux x64、macOS Intel 和 macOS Apple Silicon 产物生成在 `core/dist/bin/`。运行后，程序会在可执行文件同级创建 `data/` 目录。

## 首次使用

1. 打开 Web 面板，使用 `admin` / `admin` 登录。
2. 进入“设置 → 系统设置”修改管理员密码。
3. 如需使用 QQ 扫码登录，先部署并启动 [qq-miniapp-auth](https://github.com/liyangpengs/qq-miniapp-auth) 服务，再在“设置 → 系统设置 → 登录设置”开启 QQ 扫码登录，并填写 NapCat 接口地址和接口签名。
4. 在设置页添加游戏账号，可使用有效 Code、微信扫码或 QQ 扫码登录。
5. 为账号配置种植、牧场、自动化和好友策略，并按需设置实例级下线提醒。
6. 启动账号，在概览页确认连接状态、农场数据和实时日志。

## 数据与备份

| 运行方式 | 数据位置 |
| --- | --- |
| 源码运行 | `core/data/` |
| 二进制运行 | 可执行文件同级的 `data/` |
| Docker | `/app/core/data`，映射到 `qq-farm-data` 命名卷 |

管理员凭据、游戏账号、配置、活动状态和日志都属于运行数据。升级、迁移或重新部署前，建议先停止服务并备份整个数据目录或 Docker 命名卷。

## 开发命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 构建前端并启动后端开发服务 |
| `pnpm dev:web` | 启动 Vite 前端开发服务 |
| `pnpm dev:core` | 使用 `tsx` 启动后端 |
| `pnpm lint` | 检查并自动修复前后端代码风格 |
| `pnpm -C core typecheck` | 执行后端 TypeScript 类型检查 |
| `pnpm typecheck:web` | 执行前端 TypeScript 类型检查 |
| `pnpm build:web` | 构建 Web 面板到 `web/dist/` |
| `pnpm build:core` | 编译后端 TypeScript |
| `pnpm build` | 构建前端和后端，复用本机已编译的文件 |
| `pnpm package:release` | 构建四个平台的独立二进制文件 |
| `pnpm -C core test` | 编译 Core 并运行测试 |

## 项目文档

专题说明统一收录在 [`docs/`](docs/README.md)：

- [工具脚本](docs/tools.md)
- [网络并发模型](docs/network-concurrency.md)
- [TSDK Node.js 运行约定](docs/tsdk-runtime.md)
- [配置存储、迁移与缓存](docs/config-storage.md)
- [图鉴、变异宝典与藏品](docs/collections-20261101.md)
- [神秘商人、游戏商城与购买协议](docs/shop-protocols.md)
- [好友宠物缓存与每日同步](docs/friend-pet-cache.md)
- [个人页宠物协议](docs/pet-protocols.md)

## 免责声明

本项目仅供学习与研究用途。使用本工具可能违反游戏服务条款，由此产生的一切后果由使用者自行承担。
