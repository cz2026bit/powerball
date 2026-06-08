const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 8787);
const HOST = "127.0.0.1";
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const CACHE_FILE = path.join(DATA_DIR, "powerball-results.json");
const OFFICIAL_URL = "https://www.powerball.com/previous-results";
const ARCHIVE_URL = "https://www.powerball.net/archive";

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function sendText(res, status, body, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": contentType });
  res.end(body);
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": "PowerballStatsLocal/1.0",
          "X-Requested-With": "XMLHttpRequest",
        },
        timeout: 20000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve(fetchText(new URL(res.headers.location, url).toString()));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`Official source returned ${res.statusCode}`));
          res.resume();
          return;
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolve(data));
      }
    );
    req.on("timeout", () => req.destroy(new Error("Official source timed out")));
    req.on("error", reject);
  });
}

function parseMaxPage(html) {
  const match = html.match(/id="loadMore"[^>]*data-max="(\d+)"/);
  return match ? Number(match[1]) : 1;
}

function parseResults(html) {
  const results = [];
  const cardRegex = /<a class="card"[\s\S]*?date=(\d{4}-\d{2}-\d{2})[\s\S]*?<\/a>/g;
  let cardMatch;

  while ((cardMatch = cardRegex.exec(html))) {
    const block = cardMatch[0];
    const values = [];
    const ballRegex = /item-powerball[\s\S]*?<div>\s*(\d+)\s*<\/div>/g;
    let ballMatch;

    while ((ballMatch = ballRegex.exec(block))) {
      values.push(Number(ballMatch[1]));
    }

    if (values.length >= 6) {
      const play = block.match(/class="multiplier">\s*([^<\s]+)/);
      results.push({
        date: cardMatch[1],
        white: values.slice(0, 5),
        powerball: values[5],
        powerPlay: play ? play[1] : "",
      });
    }
  }

  return results;
}

function parseArchiveResults(html) {
  const results = [];
  const cardRegex = /<a class="archive-box"[\s\S]*?title="[^"]* for ([^"]+)"[\s\S]*?<\/a>/g;
  let cardMatch;

  while ((cardMatch = cardRegex.exec(html))) {
    const date = new Date(`${cardMatch[1]} UTC`);
    if (Number.isNaN(date.getTime())) continue;

    const block = cardMatch[0];
    const white = [];
    const ballRegex = /<div class="ball">\s*(\d+)\s*<\/div>/g;
    let ballMatch;

    while ((ballMatch = ballRegex.exec(block))) {
      white.push(Number(ballMatch[1]));
    }

    const powerball = block.match(/<div class="powerball">\s*(\d+)\s*<\/div>/);
    if (white.length === 5 && powerball) {
      results.push({
        date: toDateKey(date),
        white,
        powerball: Number(powerball[1]),
        powerPlay: "",
        source: "powerball.net",
      });
    }
  }

  return results;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function addYears(date, years) {
  const next = new Date(date);
  next.setUTCFullYear(next.getUTCFullYear() + years);
  return next;
}

function toDateKey(date) {
  return date.toISOString().slice(0, 10);
}

function dateChunks(startKey, endKey, yearsPerChunk = 5) {
  const chunks = [];
  let start = new Date(`${startKey}T00:00:00.000Z`);
  const end = new Date(`${endKey}T00:00:00.000Z`);

  while (start <= end) {
    let chunkEnd = addDays(addYears(start, yearsPerChunk), -1);
    if (chunkEnd > end) chunkEnd = end;
    chunks.push([toDateKey(start), toDateKey(chunkEnd)]);
    start = addDays(chunkEnd, 1);
  }

  return chunks;
}

async function fetchRange(startDate, endDate) {
  const firstUrl = `${OFFICIAL_URL}?gc=powerball&sd=${startDate}&ed=${endDate}`;
  const firstPage = await fetchText(firstUrl);
  const maxPage = parseMaxPage(firstPage);
  const rows = parseResults(firstPage);

  for (let page = 2; page <= maxPage; page += 1) {
    const pageUrl = `${OFFICIAL_URL}?gc=powerball&sd=${startDate}&ed=${endDate}&pg=${page}`;
    const html = await fetchText(pageUrl);
    rows.push(...parseResults(html));
  }

  return rows;
}

async function fetchArchiveYears(startYear, endYear) {
  const rows = [];

  for (let year = startYear; year <= endYear; year += 1) {
    const html = await fetchText(`${ARCHIVE_URL}/${year}`);
    rows.push(...parseArchiveResults(html));
  }

  return rows;
}

async function syncOfficialResults() {
  const today = toDateKey(new Date());
  const rows = [];

  for (const [startDate, endDate] of dateChunks("1992-04-22", today)) {
    rows.push(...(await fetchRange(startDate, endDate)));
  }

  rows.push(...(await fetchArchiveYears(1992, 1997)));

  const unique = new Map();
  for (const row of rows) {
    if (!unique.has(row.date) || row.source !== "powerball.net") {
      unique.set(row.date, row);
    }
  }

  const normalized = [...unique.values()].sort((a, b) => b.date.localeCompare(a.date));
  const payload = {
    source: "https://www.powerball.com/previous-results?game=powerball&gc=powerball",
    supplementalSource: "https://www.powerball.net/archive/1992",
    syncedAt: new Date().toISOString(),
    count: normalized.length,
    results: normalized,
  };

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(payload, null, 2));
  return payload;
}

function readCache() {
  if (!fs.existsSync(CACHE_FILE)) return null;
  return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(ROOT, safePath));

  if (!filePath.startsWith(ROOT)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendText(res, 404, "Not found");
      return;
    }

    const ext = path.extname(filePath);
    const contentType =
      ext === ".html"
        ? "text/html; charset=utf-8"
        : ext === ".css"
          ? "text/css; charset=utf-8"
          : ext === ".js"
            ? "application/javascript; charset=utf-8"
            : "application/octet-stream";

    res.writeHead(200, { "content-type": contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);

  if (requestUrl.pathname === "/api/results") {
    try {
      const refresh = requestUrl.searchParams.get("refresh") === "1";
      const cached = !refresh ? readCache() : null;
      const payload = cached || (await syncOfficialResults());
      sendJson(res, 200, payload);
    } catch (error) {
      const cached = readCache();
      if (cached) {
        sendJson(res, 200, {
          ...cached,
          warning: `官方同步失败，已使用本地缓存：${error.message}`,
        });
        return;
      }
      sendJson(res, 502, { error: error.message });
    }
    return;
  }

  serveStatic(req, res, requestUrl.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Powerball stats running at http://${HOST}:${PORT}/`);
});
