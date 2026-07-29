# 自主选型细则

配合 `styles-mapping.json` 使用。目标：**不询问用户，稳定选出一套最贴切的风格。**

## 决策顺序

```
用户点名风格？ → 映射到 prompts/*.md → 结束
     ↓ 否
recommendations[产品类型] 有命中？ → 取列表第一项（或按明暗偏好微调）→ 结束
     ↓ 否
userIntentToStyle[气质词] 有命中？ → 取第一项 → 结束
     ↓ 否
用 SKILL.md 默认启发式表 → 结束
```

## 产品类型 → 推荐（与 JSON 对齐，取首项为默认）

| 产品 | 首选 | 备选 |
|------|------|------|
| SaaS / 创业工具 | ModernDark | Saas, Professional |
| 电商 | Luxury | Professional, ModernDark |
| 作品集 | Swiss | Neo-brutalism, Sketch |
| 博客 / 媒体 | Newsprint | HumanistLiterary, Swiss |
| 仪表盘 / 后台 | ModernDark | Material, Enterprise, Fluent2 |
| 落地页 | ModernDark | Neo-brutalism, Saas |
| 移动 App | Material | Neumorphism, FlatDesign |
| 开发者工具 | TerminalCLI | ModernDark, MinimalDrak |
| Crypto | Web3 | Cyberpunk |
| 创意机构 | Neo-brutalism | Maximalism, Sketch |
| 健康 / wellness | Botanical | Organic, Claymorphism |
| 企业官网 | Enterprise | Professional, Fluent2 |
| 教育 | Academia | Professional |
| 文档站 | HumanistLiterary | Professional, Swiss |
| 对话式 AI | HumanistLiterary | — |

## 明暗微调

- 用户要 **dark** 且候选含 ModernDark / MinimalDrak / Cyberpunk / TerminalCLI / Web3 → 优先这些
- 用户要 **light / 明亮 / 清爽** → 避开纯 Dark 默认；改 Saas、Swiss、FlatDesign、Professional、Botanical
- 无偏好：按产品推荐，不强行 dark

## 气质词速查

| 词 | 指向 |
|----|------|
| modern | ModernDark, Saas, Material |
| minimal / clean | Swiss, FlatDesign, Monochrome |
| professional / corporate | Professional, Enterprise, Fluent2 |
| creative / bold | Neo-brutalism, BoldTypography, Maximalism |
| playful / fun | PlayfulGeometric, Claymorphism |
| luxury / premium | Luxury, ArtDeco |
| tech / developer | TerminalCLI, ModernDark |
| nature / eco | Botanical, Organic |
| retro / nostalgic | Retro, Vaporwave |
| futuristic | Cyberpunk, Web3 |
| editorial / literary | Newsprint, HumanistLiterary, BoldTypography |

## 避免误选

| 场景 | 不要选 | 原因 |
|------|--------|------|
| 银行/医疗/政务 | Neo-brutalism, Vaporwave, Maximalism | 信任成本高 |
| 密集数据后台 | Sketch, ArtDeco, Kinetic | 装饰压过信息 |
| 儿童/亲子 | Cyberpunk, TerminalCLI, Industrial | 气质冲突 |
| 严肃新闻 | Claymorphism, PlayfulGeometric | 不够可信 |
| 无障碍优先的企业应用 | 低对比 Monochrome 极端稿、纯霓虹 Cyberpunk | 对比与动效风险 |

## 输出约定

选型完成后只说一行，例如：

`选用设计风格：Botanical（理由：健康类消费 App + 自然亲和，避免医疗冷感）`

然后立刻 `Read prompts/Botanical.md` 并实现。
