export const levels = [
  { name: "早睡", color: "early", icon: "check", fill: "#cbf1dd", ink: "#187862" },
  { name: "稍晚", color: "middle", icon: "moon", fill: "#ffeb97", ink: "#895a00" },
  { name: "很晚", color: "late", icon: "clock", fill: "#ffcecf", ink: "#b13646" },
];
export const week = "一二三四五六日";
const pad = n => String(n).padStart(2, "0");

// A date denotes the evening, not the calendar day on the wake-up clock.
export function localDay(offset = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function monthGrid(month) {
  const [year, m] = month.split("-").map(Number);
  const offset = (new Date(year, m - 1, 1).getDay() + 6) % 7;
  const count = new Date(year, m, 0).getDate();
  const days = Array.from({ length: count }, (_, i) => `${month}-${pad(i + 1)}`);
  return { year, m, days, offset, rows: Math.max(5, Math.ceil((offset + count) / 7)) };
}

export function shiftMonth(day, delta) {
  const [year, month, date] = day.split("-").map(Number);
  const end = new Date(year, month + delta, 0);
  return localDay(0, new Date(year, month - 1 + delta, Math.min(date, end.getDate())));
}

export function parseClock(raw) {
  const match = raw.trim().match(/^([01]?\d|2[0-3])[:：]?([0-5]\d)$/);
  return match ? `${pad(match[1])}:${match[2]}` : "";
}

function minutes(time) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function sleepLevel(bed) {
  const m = minutes(bed);
  if (m >= 720 || m < 30) return 0;
  return m <= 60 ? 1 : 2;
}

export function duration(bed, wake) {
  const total = (minutes(wake) - minutes(bed) + 1440) % 1440;
  return `${Math.floor(total / 60)} 小时 ${total % 60} 分`;
}

export function statistics(days, sleep) {
  const counts = [0, 0, 0];
  for (const d of days) {
    const level = sleep[d]?.level;
    if (levels[level]) counts[level]++;
  }
  const total = counts.reduce((a, b) => a + b);
  return [...counts, total ? Math.round(counts[0] * 100 / total) + "%" : "—"];
}

// Render from the public fields only. Day selection, times, notes and replies never enter the image.
export function monthlyImage(month, sleep) {
  const canvas = document.createElement("canvas");
  canvas.width = 976;
  canvas.height = 1120;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 488, 560);
  ctx.drawImage(document.querySelector("header img"), 0, 0, 488, 152);
  const { year, m, days, offset, rows } = monthGrid(month);
  const stats = statistics(days, sleep);
  function text(value, x, y, size, color = "#322e4b") {
    ctx.fillStyle = color;
    ctx.font = `bold ${size}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(value, x, y);
  }
  function box(x, y, w, h, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  text(`${year} 年 ${m} 月 · 早睡月报`, 244, 180, 20);
  box(24, 209, 440, 51, 13, "#f8f7fc");
  levels.forEach(({ name, fill, ink }, i) => {
    box(34 + i * 101, 217, 93, 35, 10, fill);
    text(`${name}  ${stats[i]}`, 80 + i * 101, 235, 14, ink);
  });
  text(`达标率  ${stats[3]}`, 399, 235, 15, "#6852b7");
  Array.from(week, (label, i) => text(label, 58 + i * 62, 283, 13, i < 5 ? "#746f88" : "#6852b7"));
  days.forEach((day, i) => {
    const slot = offset + i;
    const x = 31 + slot % 7 * 62;
    const y = 301 + Math.floor(slot / 7) * 246 / rows;
    const h = 246 / rows - 5;
    const status = levels[sleep[day]?.level];
    if (status) box(x, y, 54, h, 11, status.fill);
    text(i + 1, x + 27, y + h / 2, 16, status?.ink);
  });
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("月报生成失败")), "image/png");
  });
}
