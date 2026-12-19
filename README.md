# 闲管家工作台（Cloudflare Pages 版）

把闲管家开放平台的日常操作（商品、订单、售后、卡密）做成一个纯静态工作台，部署在 **Cloudflare Pages** 上：

- **前端**：`public/` 下的纯静态 HTML / CSS / 原生 JS，无构建步骤、无第三方依赖。
- **后端**：`functions/` 下的 Cloudflare Pages Functions（`/api/gw` 与 `/ping`），负责用服务端环境变量里的 **AppKey / AppSecret** 本地加签、调用闲管家接口、做边缘缓存。
- **密钥**：只存在 Cloudflare Pages 的环境变量 / Secret 里，**不会出现在 GitHub 仓库和前端代码中**。

## 在线地址

- 主工作台：https://ooxianyu.pages.dev/
- 快速加库存：https://ooxianyu.pages.dev/stock.html

（项目在 Cloudflare Pages 的 `ooxianyu` 项目下，连接 GitHub 仓库 `caizhuangwei299/-` 的 `main` 分支，推送后自动构建部署。）

---

## 目录结构

```
.
├── public/                    # 静态前端（Pages 的输出目录）
│   ├── index.html             # 主工作台（商品/订单/售后/卡密/诊断）
│   ├── stock.html             # 独立轻量页：快速添加卡密库存（单文件、内联 CSS/JS、复用 /api/gw）
│   ├── _headers               # 静态资源响应头
│   └── assets/
│       ├── css/app.css
│       └── js/
│           ├── util.js        # 工具函数 / 本地缓存 / 图标
│           ├── md5.js         # 前端 MD5（仅「直连」模式本地签名用）
│           ├── api.js         # 配置 + 请求层（并发排队/超时/重试/直连或中转）
│           ├── ui.js          # Toast / Modal / 分页 / 骨架屏
│           ├── page-products.js
│           ├── page-orders.js
│           ├── page-refunds.js
│           ├── page-kami.js
│           ├── page-diag.js   # 网络诊断 / 测速
│           └── app.js         # 路由 / 设置弹窗
├── functions/                 # Pages Functions（后端）
│   ├── _lib/core.js           # MD5 签名、稳定序列化、缓存、鉴权、Path 校验
│   ├── api/gw.js              # POST /api/gw  → 代理闲管家接口
│   └── ping.js                # GET  /ping     → 健康检查（ok）
├── wrangler.toml              # Pages 项目配置（输出目录 public）
├── package.json               # 仅含 wrangler 开发依赖（本地联调用，部署可不装）
├── .dev.vars.example          # 本地环境变量模板（复制为 .dev.vars）
├── .gitignore                 # 忽略 node_modules / .dev.vars / .wrangler 等
└── README.md
```

---

## 一、部署到 Cloudflare Pages（推荐：连 GitHub 自动部署）

### 1. 把代码推到 GitHub

```bash
cd xian-guan-jia-admin
git init
git add .
git commit -m "feat: 闲管家工作台（CF Pages 前端 + Functions 后端）"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

> `.gitignore` 已排除 `.dev.vars`、`node_modules/`、`.wrangler/`，不会把密钥推上去。
> 推送前可执行 `git status` 确认列表里**没有** `.dev.vars`。

### 2. 在 Cloudflare 创建 Pages 项目

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → 左侧 **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 授权并选择你的仓库。
3. 构建设置：
   - **Framework preset**：`None`
   - **Build command**：留空
   - **Build output directory**：`public`
4. 点 **Save and Deploy**，等几十秒即可拿到 `https://<项目名>.pages.dev`。

> `functions/` 目录会被 Pages 自动识别为 Pages Functions，无需额外配置；`/api/gw`、`/ping` 自动生效，其余路径走 `public/` 静态资源。

### 3. 配置环境变量 / 密钥（关键）

项目页 → **Settings** → **Variables and Secrets** → **Add**（Production 和 Preview 可按需都配）：

| 变量名 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `APP_KEY` | ✅ | Text | 闲管家开放平台 AppKey（如 `1769508506092933`） |
| `APP_SECRET` | ✅ | **Secret（加密）** | 闲管家开放平台 AppSecret |
| `ACCESS_TOKEN` | 推荐 | **Secret（加密）** | 访问口令，防止别人拿你的 Pages 域名白嫖接口额度。设置后打开工作台 → 右上角头像 → 系统设置 → 填写相同的「访问口令」 |
| `CACHE_TTL_SECONDS` | 可选 | Text | 只读接口边缘缓存秒数，默认 `300`；`0` 关闭缓存 |
| `API_BASE` | 可选 | Text | 闲管家接口地址，默认 `https://open.goofish.pro` |
| `IMG_PUBLIC_BASE` | 可选 | Text | 上传图片后返回的访问地址前缀（如 `https://<项目名>.pages.dev`）；不填则用上传请求的站点地址 |

配置完成后到 **Deployments** 里对最新部署点 **Retry deployment**（环境变量变更需要重新部署才生效）。

**图片存储（编辑商品上传照片用）**：在 Cloudflare 控制台 → **存储和数据库 → Workers KV** 新建命名空间（如 `xgj-images`），把命名空间 ID 填到仓库根目录 `wrangler.toml` 的 `[[kv_namespaces]]`：

```toml
[[kv_namespaces]]
binding = "IMG_KV"
id = "你的KV命名空间ID"
```

推送后自动重新部署生效。`wrangler.toml` 是 Pages 配置的唯一来源，使用后控制台里的「绑定」为只读。不需要上传功能时删掉这段即可（编辑商品仍可用「粘贴图片链接」）。KV 免费额度：1GB 存储、每天 1000 次写入 / 10 万次读取，按前端压缩后约 100~300KB/张计算，够存数千张图片。

也可以用命令行设置 Secret：

```bash
npx wrangler pages secret put APP_KEY --project-name <项目名>
npx wrangler pages secret put APP_SECRET --project-name <项目名>
npx wrangler pages secret put ACCESS_TOKEN --project-name <项目名>
```

### 4. 打开使用

访问 `https://<项目名>.pages.dev`：

- 默认就是「经 Cloudflare Pages 中转」通道，前端自动请求**同源** `/api/gw`，**无需填写任何地址或密钥**。
- 如设置了 `ACCESS_TOKEN`，首次打开任意页面会提示「访问口令不正确或未填写」：点右上角头像 → 系统设置 → 填「访问口令」→ 保存即可。
- 店铺名称 `user_name` 在系统设置里按需修改（默认「叶刘军」）。

### 5. 自定义域名（可选）

Pages 项目 → **Custom domains** → **Set up a custom domain**，按提示把域名 CNAME 到 `<项目名>.pages.dev`。之后用自定义域名访问即可，`/api/gw` 仍然同源。

---

## 二、本地开发 / 联调

需要 Node.js 18+。

```bash
npm install
# 复制模板并填入真实 AppKey / AppSecret（.dev.vars 不会被提交）
cp .dev.vars.example .dev.vars
npm run dev          # 即 wrangler pages dev，默认 http://127.0.0.1:8788
```

- 打开 `http://127.0.0.1:8788`，走的是真实的 Pages Functions + 本地 `.dev.vars`。
- 也可以不装依赖，直接运行 `npx wrangler pages dev`。
- 本地调试完建议把 `.dev.vars` 里密钥清掉或删除（反正已被 git 忽略）。

> 直接双击 `public/index.html`（`file://`）也能用，但此时没有同源后端：
> - 要么在系统设置里把「中转地址」填成已部署的 Pages 地址（如 `https://<项目名>.pages.dev`）；
> - 要么切到「浏览器直连」通道，并在设置里填写 AppKey / AppSecret（只建议本机自用，别把填了密钥的浏览器配置截图外传）。

---

## 三、后端接口说明

### `POST /api/gw`

请求头：`Content-Type: application/json`；可选 `X-Force-Refresh: true`（绕过边缘缓存回源）、`X-Access-Token: <ACCESS_TOKEN>`。

```json
{ "path": "/api/open/product/list", "body": { "page": 1, "page_size": 10 } }
```

响应：闲管家原始 JSON（`code: 0` 表示成功）。响应头 `X-Proxy-Cache` 取值：`HIT`（命中缓存）、`MISS`（回源并已缓存）、`REFRESH`（强制回源）、`BYPASS`（写接口不缓存）、`OFF`（缓存关闭）。

### `GET /ping`

健康检查 / 测速，返回纯文本 `ok`；若配置了 `ACCESS_TOKEN` 则需带 `X-Access-Token` 请求头，否则返回 401 JSON。

### `POST /api/upload`（商品图片上传）

请求体为图片原始二进制，`Content-Type` 仅支持 `image/jpeg`、`image/png`、`image/webp`（服务端上限 4MB；前端会先把照片压缩成最长边 1600px 的 JPEG）。若配置了 `ACCESS_TOKEN` 需带 `X-Access-Token`。成功返回：

```json
{ "code": 0, "msg": "OK", "data": { "id": "pmx...", "url": "https://<站点>/api/img/pmx...", "key": "img/pmx...", "size": 121036, "type": "image/jpeg" } }
```

图片写入 KV 绑定 `IMG_KV`（键 `img/<id>`），服务端会校验文件头魔数，拒绝伪装成图片的其它内容。

### `GET /api/img/<id>`

公开读取上传的图片（id 为随机串、不可枚举），返回 `Cache-Control: public, max-age=31536000, immutable` 与 `ETag`（支持 `If-None-Match` 304）；不存在返回 404 JSON。

### 后端做了什么

1. **签名**：`sign = md5(AppKey + "," + md5(stableStringify(body)) + "," + timestamp + "," + AppSecret)`，请求 `https://open.goofish.pro{path}?appid=...&timestamp=...&sign=...`，POST JSON body。
2. **只读接口边缘缓存**（Cloudflare Cache API，默认 300 秒）：`product/list`、`product/detail`、`order/list`、`trade/refund/list`、`trade/refund/detail`、`trade/refund/refused/reason`、`kami/kind/list`、`kami/kind/info`、`kami/category/list`，以及新建商品用到的 `product/category/list`、`product/pv/list`、`user/authorize/list`、`user/address/list`。按 `product / order / refund / kami` 四个分组管理「缓存代」：任意写接口成功后只自增受影响分组的缓存代，该分组所有分页/筛选/详情缓存一起立即失效（例如退款操作会同时失效 `refund` 与 `order`）；缓存写入用 `waitUntil` 放后台，不拖慢首次回源响应。响应头 `X-Proxy-Cache`（HIT/MISS/REFRESH/BYPASS/OFF）与 `X-Proxy-Age` 会暴露给前端，诊断页据此显示「命中 / 回源 / 强刷」标签。
3. **写接口不缓存**（`product/create`、`product/edit`、`product/edit/stock`、`product/publish`、`product/downShelf`、`product/delete`、`order/ship` 等），成功后按分组失效只读缓存，响应带 `Cache-Control: no-store`。

### `POST /api/open/product/create`（新建商品）

工作台「新建商品」抽屉调用：必填 `item_biz_type`、`sp_biz_type`、`channel_cat_id`、`price`、`express_fee`、`stock`、`publish_shop[]`（`user_name / province / city / district / title / content / images`）。**多规格**通过 `sku_items[]`（`price` 分、`stock`、`sku_text` 如 `天数:3天`、`outer_id`）传入，此时顶层 `price` 取各规格中的最低价、`stock` 取各规格库存之和；可选 `channel_pv[]` 商品属性、`original_price`、`outer_id`、`stuff_status`、`express_way`。创建成功后商品状态为 `21`（待发布），再在列表里上架。

多规格界面采用「**先规格名，再属性值**」：每个规格组填写规格名（最多 4 字，如 `等级`、`颜色`），再逐个添加属性值（最多 20 字，如 `30级1000W`）。只有 1 个规格名时，每个属性值对应一条 `sku_items`（SKU 文本 `规格名:属性值`）；填写多个规格名时，前端自动按笛卡尔积生成组合（如 `等级:30级1000W;区服:国服`），每个组合单独填写售价、库存、编码。多规格至少 2 个 SKU、最多 30 个。

**类目全局搜索**：输入关键词时按需请求 `product/category/list`（不传 `sp_biz_type` 返回当前商品类型下全部行业的类目，普通商品约 21017 个，结果在页面内缓存），当前行业结果优先显示，跨行业结果标注 `『行业』`；选中其他行业类目会自动切换「行业」并加载对应商品属性。打开抽屉时仍只请求当前行业类目，不输入关键词不会拉取全量数据。
4. **安全**：只允许 `/api/open/...` 形式的路径（拒绝 `..`、`//`、带 query 的路径、外部 URL），避免被当成任意代理；请求体上限 1MB；上游 25 秒超时；可选 `ACCESS_TOKEN` 访问口令（常量时间比较）。
5. 所有响应带 `Access-Control-Allow-Origin: *`，方便你从本地 `file://` 或其他域名调用。

---

## 四、前端功能与优化点

| 页面 | 说明 |
| --- | --- |
| 商品管理 | 状态筛选、本页搜索、置顶、缩略图懒加载（每个商品按需请求 1 次详情，并发 2）、规格面板就地改价/改库存、抽屉编辑商品（标题/价格/库存/描述/多规格/图片）、**编辑商品时上传照片**（多选、自动压缩、上传中占位、封面角标、左右调序、删除、粘贴链接添加，最多 9 张，存 Cloudflare KV 图床）、**新建商品**（商品类目**全局搜索**：跨行业匹配并自动切换行业、商品属性、发布店铺、商家发货地、单规格 / 多规格（**先填规格名，再逐个添加属性值**，多规格名自动组合 `sku_items`）、图片上传，创建后为待发布并自动切到待发布筛选）、上下架确认、待发布商品删除 |
| 订单管理 | 状态下拉筛选、订单号精确查询、本页关键词筛选、行内展开明细 |
| 售后管理 | 状态/类型筛选；同意退款（含退货地址表单并记忆）、拒绝（先拉拒绝原因列表）、售后详情 |
| 卡密管理 | 卡种 / 分类两个标签页；卡种编辑、删除、查看；批量导入卡密（每行一条，成本元→分，>500 条二次确认）；分类新建/编辑/删除 |
| 网络诊断 | 一键测速（3 次连通性 + 5 个只读业务接口）、KPI、瓶颈判定、实时请求日志 |

请求层特性：并发上限 6、超时中断、只读请求失败自动重试 1 次、同请求去重、本地 `sessionStorage` 缓存（默认 5 分钟，过期先显示旧数据再后台同步）、请求日志环形缓冲。

### 独立页：快速添加卡密库存 `/stock.html`

部署后直接访问 `https://<项目名>.pages.dev/stock.html`（主工作台侧栏「工具 → 快速加库存」也有入口）。

- **单文件**（CSS/JS 全部内联，不加载主工作台的任何脚本与样式），只做「选卡种 → 粘贴卡密 → 提交」一件事，首屏只发 1 个卡种列表请求（每次 50 个，底部可关键词在线搜索全部）。
- **复用已部署后端**：默认同源调用 `/api/gw`，`X-Access-Token` 与主站共用同一口令；在 Pages 站点上直接用，无需额外配置。
- 支持：记住上次选择的卡种、实时统计条数并自动去重（重复行合并）、成本按元输入显示换算分、优先售出 / 覆盖库存选项、超过 500 条与勾选覆盖时二次确认、提交成功后强制刷新该卡种库存并保留最近 8 条提交记录（仅本机 localStorage）。
- 如果把这个 HTML 单独放到别处或本地双击打开，点右上角「设置」填已部署的 Pages 地址（和访问口令）即可继续复用同一后端。

> 相对旧版的修正：旧卡密页把接口返回的「元」当成「分」再除以 100，新版已改正（成本/价格按元处理，提交时再转分）；售后页不再每次强制回源；用非阻塞 Toast 替代 `alert/confirm`。

---

## 五、常见问题

- **页面报「服务端未配置 APP_KEY / APP_SECRET 环境变量」**：环境变量没配或配完没重新部署 → 补配后 Retry deployment。
- **提示「访问口令不正确或未填写」**：服务端设了 `ACCESS_TOKEN`，去右上角头像 → 系统设置 → 填相同口令并保存。
- **改完环境变量不生效**：到 Deployments 里 Retry 最新部署。
- **想清掉浏览器本地缓存**：系统设置 → 「清空本地缓存」。
- **免费额度**：Pages 静态请求免费不限量；Functions 免费版每天 10 万次调用，个人自用足够。
- **诊断页显示 /ping 约 90ms，但业务接口 0.9–1.5 秒，为什么？**
  - `/ping` 是纯边缘函数，不访问闲管家，90ms ≈ 你的网络到 Cloudflare 边缘的往返。
  - 业务接口如果标签是「回源」，耗时 = 本机→边缘 + 边缘→闲管家源站往返 + 闲管家处理时间。Cloudflare 边缘在境外，闲管家源站在国内，这一跳容易到几百毫秒～1 秒多，且各接口快慢不同（卡密分类等查询更重）。
  - 再看诊断页第二次测速：大多数接口变成「命中」，耗时接近 `/ping`，因为直接读边缘缓存、不再回源。第一次都是回源属于正常现象；缓存默认 300 秒，可在环境变量把 `CACHE_TTL_SECONDS` 调大（如 `600`）。
  - 如果主要在本机/国内网络使用、想每次都直连源站：右上角头像 → 系统设置 → 请求方式切到「浏览器直连闲管家接口」并填写 AppKey / AppSecret（只存在本机浏览器 localStorage，公开电脑上别这么做）。实测国内直连源站约 150–300ms，通常比经 Cloudflare 边缘回源更快。
- **安全提醒**：`APP_SECRET` 只放在 Cloudflare 环境变量（建议 Secret 类型）。不要把它写进前端或提交到 Git；`ACCESS_TOKEN` 建议设置，避免别人用你的域名消耗接口额度。
