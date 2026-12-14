<div align="center">

# NextTHUxk · 独立分叉

清华本科生选课增强浏览器扩展 · Svelte 5 + TypeScript + Tailwind 4

</div>

> 在原教务选课页面叠加双栏工作台：随时查询、草稿编排、中签概率与趋势、学分模拟、课表冲突检测。
>
> **本仓库是 [smartThise/NextTHUxk](https://github.com/smartThise/NextTHUxk) 的独立分叉（Jiuzhixinzhi），不是上游官方发行版，也不与上游保持同步。**

## 与上游的关系

| | |
|---|---|
| 上游 | [smartThise/NextTHUxk](https://github.com/smartThise/NextTHUxk)（OneTHU 团队，MIT） |
| 本仓库 | [Jiuzhixinzhi/NextTHUxk](https://github.com/Jiuzhixinzhi/NextTHUxk)，自 2026-09 起独立维护 |
| 分叉点 | 上游 v2.0（commit `745429e`，2026-09-05） |
| 分叉后 | 从 v3 起整体重写为 Svelte 5 + TypeScript + Tailwind 4，UI 与状态层和上游不再同构 |
| 同步策略 | **不 rebase、不合并上游历史**；只逐条评估并选择性移植上游的机制性修复（重写落地，不 cherry-pick） |
| 版本线 | 本仓库 v3.x；上游 v2.4.x。两套版本号没有对应关系 |

- 两仓库的扩展 ID 相同（`nextthuxk@guojl06.github.io`），**不能同时安装**；切换前先移除旧版。
- 本仓库的问题与建议请提到本仓库；上游独有的问题请去上游反馈。
- 本仓库不发布经 Mozilla / Chrome 商店签名的正式包，安装方式见下。

## 与上游的主要差异

- **架构重写**：vanilla JS + `NX.*` 全局命名空间 → Svelte 5 runes + TypeScript 分层（`domain` / `api` / `stores` / `components`），Vite 双构建（content 单 IIFE + popup ESM）。
- **草稿取代暂存**：命名草稿可直接编辑、任意时刻一份活跃草稿；「加入草稿」不提交正选并硬阻断新时间冲突；提交时按课班差量对齐。
- **移除 AI 排课 / AI 搜索**；保留校评徽章与 THU选课社区点评。
- **志愿调整**：改用 `showMsg` 通知优先分派 + 轮询回读已选表确认，不再固定等待；失败也刷新，不再出现「教务改了却报失败」。
- **优先志愿**：已选表的「优先志愿」直接解析为独立档位，不再弹窗让你手选 1/2/3，也不再需要「我符合优先」开关（未选课仍保留预估开关）。
- **课表预览**：块内不再重复钟点（hover 查看完整时间）、周次与概率同行、整点轴与网格同源。
- **兼容底线**：Firefox 128+；无 ES module content script。

## 安装

### Chrome / Edge

1. 到 [Releases](https://github.com/Jiuzhixinzhi/NextTHUxk/releases) 下载 `nextthuxk-<版本>.zip`，或按下方「从源码构建」自行产出。
2. 解压后打开 `chrome://extensions`（Edge：`edge://extensions`），开启「开发者模式」。
3. 「加载已解压的扩展程序」→ 选择解压目录。

更新：用新包覆盖原目录 → 回到扩展页点「重新加载」。若出现新旧实例冲突，先移除旧版再加载。

### Firefox

- 本仓库的 `*.xpi` 与 zip 内容相同、**未经 Mozilla 签名**，Firefox 正式版不能永久安装。
- 临时加载：`about:debugging` → 「本临时附加组件」→ 选择解压目录里的 `manifest.json`（重启浏览器后失效）。
- 需要永久安装请使用 Firefox Developer Edition / Nightly 并关闭签名校验，或自行提交 AMO 签名。
- Firefox 最低版本 **128**（Tailwind 4 的 CSS 基线）。

### 从源码构建

```bash
pnpm install
pnpm build        # 产出 dist/（content.js 单 IIFE + popup + manifest/icons）
```

加载 `dist/` 目录即可。开发监听用 `pnpm dev`。

## 功能

- **随时查询**：不再整库预爬，按需向教务分页取数；课名 / 课号 / 教师模糊搜索，外校课（北大 PK/GPK、北外 BW）同样支持；卡片标注四大通识课组。
- **草稿编排**：至多 5 份命名草稿，活跃草稿即改即存；冲突硬阻断、已选载入、JSON 导入导出、一键设为占用。
- **中签概率**：志愿级联模型、课卡 / 草稿 / 课表三处同源；优先任选档独立成格；检查点窗口留存历史，涨跌与趋势可看。
- **学分中签模拟**：精确动态规划卷积，给出期望学分、最可能总分与「至少达到 N 学分」的概率；实时取值 / 手动覆盖双模式。
- **课表预览**：周一至周日 × 时间轴分道，已选 / 活跃草稿 / 其它草稿切换；周六、周日可分别隐藏；点击课块定位左侧，悬停 ✕ 退选或移除。
- **时间冲突**：周次感知（1-8 周与 9-16 周、单双周不误报），外校课文字说明里的钟点同样参与。
- **培养方案**：覆盖正选 + 全部草稿，含体育互认与英语替代规则。
- **社区点评**：THU选课社区评分徽章 + 实时点评正文，全程 fail-soft；校评 7 档分布。
- **备份与学期**：草稿 / 占用 / 概率缓存一键导出导入；学期自动检测与切换。
- **自动更新**：检查 GitHub Releases，新版本在顶部提示。

## 数据与隐私

- 选课操作走原系统表单提交，与手动操作等价；个人数据（草稿、缓存、配置）全部保存在浏览器本地。
- 课程目录按需查询并做会话缓存；志愿数据按教务检查点（8:00 / 12:00 / 16:00 / 20:00）同步；已选课程每次打开工作台实时获取。
- 扩展代码不包含任何个人数据。

## 第三方数据与授权（THU选课社区）

- 社区评分、点评数量与点评正文由 [THU选课社区](https://thubook.help/thucourse/) 的贡献者创作，以 **[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.zh)** 授权。
- 允许署名转载与非商业性二次展示；禁止将点评数据用于任何商业目的。
- 本扩展只在浏览课程 / 打开点评弹窗时实时读取公开接口，并随内容展示来源；不在本地分发或转售点评数据库。
- 点评著作权归原作者所有；引用请保留「THU选课社区」与作者信息。

## 开发

```bash
pnpm dev          # 构建监听（改完重载扩展）
pnpm test         # vitest（纯域逻辑）
pnpm check        # svelte-check
pnpm build        # 发布构建 → dist/
```

```
src/
├─ content/       # 入口 + Svelte 工作台 + app.css（玻璃令牌）
├─ popup/         # 扩展弹出页
└─ lib/
   ├─ core/ net/ site/ storage/   # 常量 / GBK 与 HTTP / WebVPN / 存储
   ├─ domain/                     # 纯函数：时间·冲突·概率·草稿·方案覆盖…
   ├─ api/                        # 搜索 / 记录 / 志愿 / 写接口
   ├─ reviews/ update/            # 社区点评 / 更新与检查点
   └─ stores/                     # Svelte 5 runes 状态与编排
tests/                            # vitest
```

- 领域语言：[CONTEXT.md](CONTEXT.md)；协作与硬性规则：[AGENTS.md](AGENTS.md)；架构决策：[docs/adr](docs/adr)。
- 发布：推送 `v*` tag 触发 CI（tag ↔ manifest 一致性守门 → check → test → 打包 zip/xpi → Release）。

## 贡献者与版权

- **上游 NextTHUxk**：由 [smartThise](https://github.com/smartThise)（OneTHU 团队）创建并维护，上游贡献者包括 [dogwen111](https://github.com/dogwen111)、[user-A100](https://github.com/user-A100)、[DrLee-lihr](https://github.com/DrLee-lihr) 等；原始设计与实现版权归其作者。
- **本分叉**：由 [Jiuzhixinzhi](https://github.com/Jiuzhixinzhi) 维护（主要提交者 [cup113](https://github.com/cup113)），分叉贡献者包括 [user-A100](https://github.com/user-A100)、[DrLee-lihr](https://github.com/DrLee-lihr)。
- **第三方数据**：THU选课社区数据版权归点评作者，按 CC BY-NC 4.0 使用（见上）。
- 本仓库代码沿用上游的 MIT 许可；完整许可见 [LICENSE](LICENSE)。

## License

MIT
