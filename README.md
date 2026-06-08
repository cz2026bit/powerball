# Powerball 历史号码统计

本地单页系统，用 Powerball 官方历史开奖页同步数据，并计算每个号码的历史出现频率。

## 运行

```bash
node server.js
```

打开：

```text
http://127.0.0.1:8787/
```

## 功能

- 从官方 Powerball 历史结果页同步并缓存全部分页数据
- 按全部历史、当前规则期或自定义日期范围筛选
- 分别统计白球 1-69 和 Powerball 1-26 的出现次数、每期开奖出现概率、球池占比
- 自动列出出现概率最低的白球和 Powerball
- 查看最近 1000 期每期开奖的奖金分配，包括特等奖、一等奖和 Power Play 奖金
- 首页提供春夏秋冬 4 张 9:16 手机竖屏海报，可下载带 Logo 的 PNG
- 支持导入 CSV 或 JSON 数据

## 更新奖金缓存

静态页面使用 `data/powerball-prizes.js` 展示最近 1000 期奖金分配。需要更新时运行：

```bash
node scripts/build-prize-cache.js 1000 12
```

参数含义：第一项是抓取期数，第二项是并发数。

## CSV 格式

支持以下列名：

```csv
date,n1,n2,n3,n4,n5,powerball
2026-06-06,16,32,55,59,64,3
```

也支持 `draw_date`、`drawDate`、`pb`、`red` 等常见列名。

## 说明

系统计算的是历史样本中的经验频率，不是下期中奖保证。Powerball 每次开奖是独立随机事件，低频号码只表示过去样本中出现较少。
