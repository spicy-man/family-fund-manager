# AGENTS.md

## 协作与只读边界
- **先核实再改，最小改动**：严格按当前授权执行；提问、反馈异常、疑虑或要求 review 时默认只读分析给方案，拿到明确授权后再改；只改必需内容，不顺带重构、升级依赖、丢弃修改、改写历史或强推。
- **双人独立 Review**：仅在查 bug、分析异常/疑虑或要求 review 时触发（普通开发/提交/发版/问答不触发）；派 2 个独立只读 subagent 各自审查**完整范围**（不拆分、不互通结论、审查前不预读 `docs/technical/CODE_REVIEW.md`、`docs/technical/reviews/` 与 `docs/project/TASKS.md`），主 agent 核实后汇报位置/触发条件/影响/方案（不自动改代码）；授权修复后须基于最新代码再经双人独立复审直至均无未解决有效问题（禁主 agent 自审冒充）。

## 操作范围（按需执行，不自动追加）
- **普通开发/修复**：仅改代码并按风险验证，不自动 `commit`/`push`/`tag`/`deploy`/升版本。
- **`commit`**：核对差异、按风险验证、逐项暂存授权文件并本地提交（中文标题；发版提交用 `v{VERSION} 简要标题` 无句号 + 空行 + `- ` 要点）；禁提交 `data/*`（保留 `.gitkeep`）、`backups/`、`dist-demo/`、`dist/`、`*.zip`、`.env*`、`.agents/`、`.codex/`、凭据与临时文件；不自动 push/tag/deploy/升版本。
- **`push`**：仅推送指定引用（推 `main` 会自动触发 `.github/workflows/demo-pages.yml` 部署在线沙盒；纯文档免部署可加 `[skip ci]`）；不新建提交或打标。
- **`push tag`**：仅推送指定已有标签，不新建 Release 或推其他分支。
- **`deploy`**：构建并部署确定产物、核验线上结果，不无关提交或打标。
- **`tag` / 完整发版**：
  1. 同步 4 处版本：`package.json`、`package-lock.json`（顶层与 `packages[""]`）、`public/index.html`（`.sidebar-version`）及 `CHANGELOG.md` 顶部 `目前系统版本为 **v{VERSION}** (更新日期: {YYYY-MM-DD})。` 与标题 `## ✨ v{VERSION} 简要标题 [NEW]`（修复 `🔧 / [FIX]`、破坏性 `💥 / [BREAKING]`，至少一条 `- ` 用户可感知项）。
  2. 发布前验证：`npm test` + `node scripts/release-notes.js v{VERSION}` + `npm run demo:build` + `git diff --check`（涉页面交互则隔离起服或预览 `dist-demo/`）。
  3. 提交并推 `main`（跟进 `demo-pages.yml`）→ 建并推 `v{VERSION}` 标签（由 `.github/workflows/release.yml` 自动打包并发布 Release，**禁手动 `gh release create`**，不复用或强推旧标签）→ 核验在线沙盒与 Release 附件 `family-fund-manager_v{VERSION}.zip` 及说明。

## 验证、安全与汇报
- **按风险最小充分验证**：文档仅核差异与链接；局部改跑定向单测；核心/跨模块扩大范围。重点守护：财务计算与历史回放（`decimal.js`、高水位、`disposalVersion`）不改既有结果；本机安全边界（`127.0.0.1`、`lib/local-request-policy.js`、严格 CSP，改动验 `test/test-security-policy.js`）；前端/共享逻辑改动验 `npm run demo:build` 与 `test/test-static-demo.js` / `test/test-demo-sandbox.js`。
- **数据与锁保护**：严禁在测试/验证中读写正式 `data/` 与 `backups/`；`npm test` 自带隔离，单独跑测试或起服**须**设临时 `FUND_DATA_DIR`、`FUND_BACKUP_DIR`、`FUND_EXTERNAL_SYNC=0`；运行中禁手工改 `data/` 或删 `.fund-manager.lock/`、`.snapshot-transaction.json`。
- **CI 恢复与汇报**：Pages 失败从 `main` 点 **Run workflow**（不重跑旧工作流）；Release 失败先清 draft 再处理。未运行的检查绝不宣称通过；严格区分 `本地提交 ≠ 远端推送`、`本地标签 ≠ 远端标签`、`构建成功 ≠ 部署成功`。
