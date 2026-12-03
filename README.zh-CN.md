<div align="center">

# tacitly

**Agent 每天都在重复踩同样的坑。tacitly 让经验沉淀下来。**

它读取 Agent 的工作会话，把真正有效的做法提炼成一张张小的知识卡片——带证据、带可信等级、经过人工确认——再以
[Agent Skills](https://agentskills.io)、`AGENTS.md` 片段和 MCP 服务的形式还给每一个 Agent。

[快速开始](#快速开始) · [工作原理](#工作原理) · [团队使用](docs/team-mode.md) · [核心概念](docs/concepts.md) · [English](README.md)

</div>

---

人和 Agent 每天都在重新发现同样的事情：容易忘的部署参数、没有 `region` 字段的那张表、有两种口径的指标、只有用
`uv run` 才能跑通的测试命令。这些知识其实都在——只是躺在没人会再翻的聊天记录里。

现在已经有很多工具在“存”Agent 的知识：**Agent Skills** 负责打包，**记忆层**记住用户的事实，**自进化 Agent**
改写自己的 playbook。缺的是团队真正敢依赖的那一段：**有证据**、**有人确认过**、**像代码一样有版本**、并且**知道用了到底有没有用**。tacitly 做的就是这一段。

```text
  会话 ─▶ 提炼 ─▶ 收件箱 ─▶ 评审 ─▶ 卡片（git）─▶ Skills · AGENTS.md · MCP ─▶ Agent
   ▲                                                                       │
   └──────────────────────── 结果回流：到底有没有帮上忙？ ◀────────────────────┘
```

## 有什么不同

- **没有证据就不算数。** 每张卡片都引用来源会话里的原文。原文在会话里找不到，这条就直接丢弃。模型说“用户确认过”，只有会话里真的出现了认可，才会被采信。
- **不用人点也能学。** 人很少点赞，所以机器自己也记账：这条路径跑通了吗（看人的反应，没有反应就看工具是否执行成功）？同样的经验有没有在别的会话、别的日子里再次出现？用了它的会话后来顺不顺利？反复出现且一直有效的经验会被自动验证；用了老出错的会被自动撤回。
- **可信度要挣，而且绑定文字本身。** 卡片从 `observed`（观察到）→ `validated`（机器有证据）→ `confirmed`（有人说可行）→ `reviewed`（有人读过卡片并通过）。改了文字，可信度就重置——除非是评审人自己改的。针对旧版本的晚到反馈，不会给新版本背书。
- **先个人，再通过晋升进入团队。** 先私下积累；把卡片分享给团队时，它进入团队的收件箱。多个人各自独立晋升同一条知识，确认次数会累加，评审人一眼就能看到。个人的偶然习惯不会意外变成团队规范。
- **文件，而不是数据库。** 卡片就是 git 仓库里的 Markdown。评审就是 PR，回滚就是 `git revert`，审计就是 `git log`，不需要额外部署服务。
- **被检索不等于帮上忙。** Agent 通过 MCP 按需取用，并回报是否有用。反复出错的卡片会被标记，持续有用的卡片保持新鲜。
- **过期是“重新验证”，不是删除。** 过了复核日期的卡片仍会提供，但标记为需要验证，直到有人再次确认。
- **出门之前先脱敏。** API Key、令牌、密码、连接串、邮箱、手机号、家目录路径，在发给模型或写入卡片之前都会被移除；分享到团队时还会再用更严格的规则过一遍。

## 快速开始

需要 Node.js 22+。

```bash
npm install -g tacitly            # 或者直接用 `npx tacitly ...`
tacitly init                      # 创建 ~/.tacitly/kb
```

提炼需要一个模型来读会话。默认通过 Anthropic API 调用 Claude（`ANTHROPIC_API_KEY`，或 `ant auth login` 的登录配置）。
想用别的模型？用 `--provider command --command "<任何从 stdin 读提示词的命令行>"`。完全不用模型？`--no-llm`
仍然会学到你明确让 Agent “记住”的内容。

```bash
tacitly learn --since 14d         # 读取最近 14 天的 Claude Code 和 Codex 会话
tacitly review                    # 可选：逐条接受、拒绝、编辑或确认
```

之后让它自己跑：`tacitly learn --auto --quiet` 只有在距上次超过一天、且攒够新会话时才会真正执行，所以可以在每次会话结束时都调用它，比如挂在 Claude Code 的 `SessionEnd` 钩子上（[配置方法](docs/integrations.md#learning-automatically)）。

把知识还给 Agent：

```bash
# Claude Code：在所有项目里按需取用
claude mcp add --scope user tacitly -- npx -y tacitly serve

# 把做法导出为 Agent Skills（任何支持 SKILL.md 的工具都能用）
tacitly export skills --out ~/.claude/skills

# 把偏好和坑写进指令文件（只改动它自己管理的那一段）
tacitly export agents-md --file AGENTS.md
```

不想用 API Key 和自己的数据也能体验：[问数示例](examples/text-to-sql) 用录制好的模型输出，回放三段虚构的数据分析会话。

## 工作原理

1. **读会话。** 适配器把 Claude Code 会话、Codex 会话，或任何按开放的[会话格式](docs/episode-format.md)写出的 Agent
   记录（一行一个会话，可带点赞/点踩）统一成同一种结构。只有人亲手输入的文字才算“人话”；注入的提醒、指令文件、编辑器上下文、粘贴的日志都会被过滤。
2. **识别信号。** 中英文的确定性规则：认可（“可以了”“that works”）、纠正、明确的记忆指令（“以后一律…”“from now on…”）、工具失败后又成功、反馈、对已有知识的检索。
3. **提炼。** 明确的记忆指令不经模型就变成偏好卡片。其余——做法、坑、术语、澄清、示例——由模型提取，且必须引用证据。每一条都会回到会话原文里核对、脱敏，再与已有知识合并（再次出现 → 增加证据；与被拒绝的想法相同 → 直接压制）。
4. **验证。** 新卡片先进 `inbox/`。个人知识库在机器有了证据（反复出现、路径跑通）或有人确认后启用；团队知识库必须有人评审，机器验证过的排在评审队列最前面。`tacitly review` 两分钟就能过一遍；团队里就是一个 PR。
5. **使用。** Agent 通过 MCP 检索和阅读卡片，做法变成 Agent Skills，价值最高的偏好和坑写进 `AGENTS.md`。
6. **度量。** 每次检索、阅读、回报都记录在本地台账里，之后的会话也会显示用了某张卡片后事情顺不顺利。每次 `learn` 结束都会自动跑 `tacitly maintain`：验证一直有效的、撤回老出错的、清掉只出现过一次的候选、处理复核日期、找出疑似重复。`tacitly stats` 看学到了什么、用到了什么、哪些真的有用。

## 团队使用

在一个仓库里执行 `tacitly init --team`，用 CODEOWNERS 保护 `cards/`，就得到一个有评审的团队知识库：

- 成员把自己已确认的个人卡片晋升过去（`tacitly promote <id> --to <团队仓库>`）；
- 服务端 Agent、对话产品可以直接按会话格式把会话（含每个用户的反馈）喂进来；
- 评审人在 PR 里接受、修改或拒绝；
- 每个 Agent 同时使用两份：`tacitly serve --kb ~/.tacitly/kb --kb ~/work/team-knowledge`。

详见 [docs/team-mode.md](docs/team-mode.md)。

## 隐私

所有数据都是本地文件。除了 `learn` 时发给你所配置模型的、已脱敏的会话摘录，不会向任何地方发送数据（用 `command`
提供方接本地模型，连这一步也可以留在本机）。威胁模型（包括提示词注入和知识投毒）见 [docs/security.md](docs/security.md)。

## 许可证

[Apache-2.0](LICENSE)
