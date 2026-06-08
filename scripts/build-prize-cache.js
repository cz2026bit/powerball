const fs = require("fs");
const https = require("https");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.join(__dirname, "..");
const RESULTS_FILE = path.join(ROOT, "data", "powerball-results.json");
const OUT_JSON = path.join(ROOT, "data", "powerball-prizes.json");
const OUT_JS = path.join(ROOT, "data", "powerball-prizes.js");
const LIMIT = Number(process.argv[2] || 1000);
const CONCURRENCY = Number(process.argv[3] || 10);

const TIER_LABELS = {
  "m5-pb": "特等奖 / Match 5 + Powerball",
  m5: "一等奖 / Match 5",
  "m4-pb": "二等奖 / Match 4 + Powerball",
  m4: "三等奖 / Match 4",
  "m3-pb": "四等奖 / Match 3 + Powerball",
  m3: "五等奖 / Match 3",
  "m2-pb": "六等奖 / Match 2 + Powerball",
  "m1-pb": "七等奖 / Match 1 + Powerball",
  "m0-pb": "八等奖 / Powerball",
};

function cleanText(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function numberText(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return "";
  return cleaned;
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "accept-encoding": "gzip, deflate, br",
          "user-agent": "PowerballStatsPrizeCache/1.0",
        },
        timeout: 20000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve(fetchText(new URL(res.headers.location, url).toString()));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          res.resume();
          return;
        }

        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          const encoding = res.headers["content-encoding"];
          const done = (error, decoded) => {
            if (error) reject(error);
            else resolve(decoded.toString("utf8"));
          };

          if (encoding === "gzip") zlib.gunzip(buffer, done);
          else if (encoding === "deflate") zlib.inflate(buffer, done);
          else if (encoding === "br") zlib.brotliDecompress(buffer, done);
          else resolve(buffer.toString("utf8"));
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
  });
}

function parsePrizeBreakdown(html) {
  const jackpotMatch = html.match(/estimated-jackpot[\s\S]*?<span class="prize-label">\s*Estimated Jackpot:\s*<\/span>\s*<span>([\s\S]*?)<\/span>/);
  const cashMatch = html.match(/cash-value[\s\S]*?<span class="prize-label">\s*Cash Value:\s*<\/span>\s*<span>([\s\S]*?)<\/span>/);
  const tbody = html.match(/<table class="winners-table[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/);
  const tiers = [];

  if (tbody) {
    const rowRegex = /<tr>([\s\S]*?)<\/tr>/g;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(tbody[1]))) {
      const row = rowMatch[1];
      const classMatch = row.match(/item-powerball\s+([a-z0-9-]+)/);
      const key = classMatch ? classMatch[1] : "";
      if (!key || !TIER_LABELS[key]) continue;

      const getCell = (label) => {
        const pattern = new RegExp(`<td[^>]*data-label="${label}"[^>]*>([\\s\\S]*?)<\\/td>`);
        const match = row.match(pattern);
        return match ? numberText(match[1]) : "";
      };

      tiers.push({
        key,
        name: TIER_LABELS[key],
        winners: getCell("Powerball Winners"),
        prize: getCell("Powerball Prize"),
        powerPlayWinners: getCell("Power Play Winners"),
        powerPlayPrize: getCell("Power Play Prize"),
      });
    }
  }

  return {
    estimatedJackpot: jackpotMatch ? cleanText(jackpotMatch[1]) : "",
    cashValue: cashMatch ? cleanText(cashMatch[1]) : "",
    tiers,
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;

  async function run() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, run));
  return results;
}

async function main() {
  const payload = JSON.parse(fs.readFileSync(RESULTS_FILE, "utf8"));
  const draws = payload.results.slice(0, LIMIT);
  const prizes = {};
  let completed = 0;

  await mapLimit(draws, CONCURRENCY, async (draw) => {
    const url = `https://www.powerball.com/draw-result?gc=powerball&date=${draw.date}`;
    const html = await fetchText(url);
    prizes[draw.date] = parsePrizeBreakdown(html);
    completed += 1;
    if (completed % 50 === 0 || completed === draws.length) {
      console.log(`Fetched ${completed}/${draws.length}`);
    }
  });

  const out = {
    source: "https://www.powerball.com/draw-result?gc=powerball&date=YYYY-MM-DD",
    generatedAt: new Date().toISOString(),
    count: Object.keys(prizes).length,
    prizes,
  };

  fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2));
  fs.writeFileSync(OUT_JS, `window.POWERBALL_PRIZES = ${JSON.stringify(out)};\n`);
  console.log(`Wrote ${OUT_JSON}`);
  console.log(`Wrote ${OUT_JS}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
