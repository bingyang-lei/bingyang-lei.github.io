import { parseClock, sleepLevel } from "./calendar.js";

const prefix = "sleep-plan:v1:";
const api = "https://mantledb.sh/v2/";
const channels = ["sleep", "feedback"];
const encode = text => new TextEncoder().encode(text);
const hex = size => Array.from(crypto.getRandomValues(new Uint8Array(size)), n => n.toString(16).padStart(2, "0")).join("");
const keyBytes = hexString => Uint8Array.from(hexString.match(/../g), byte => parseInt(byte, 16));

function read(key, initial) {
  const data = localStorage.getItem(prefix + key);
  return data === null ? initial : JSON.parse(data);
}

function write(key, value) {
  localStorage.setItem(prefix + key, JSON.stringify(value));
}

// Never put either user's keys into the site build or a URL query.
// The invitation carries only the comment write capability, not the sleep write key.
export function inviteLink(pair) {
  const url = new URL(location.pathname, location.origin);
  url.hash = `join=${[pair.sleep, pair.feedback, pair.secret, pair.feedbackKey].join(".")}`;
  return url.href;
}

export function parseInvitation(hash) {
  const match = hash.match(/^#join=([a-f0-9]{32})\.([a-f0-9]{32})\.([a-f0-9]{64})\.([a-zA-Z0-9_-]{64})$/);
  if (!match || match[1] === match[2]) return null;
  const [, sleep, feedback, secret, feedbackKey] = match;
  return { sleep, feedback, secret, feedbackKey };
}

async function request(path, method = "GET", key, data) {
  const headers = { Accept: "application/json" };
  if (key) headers["X-Mantle-Key"] = key;
  if (data) headers["Content-Type"] = "application/json";
  const res = await fetch(api + path, {
    method, headers, body: JSON.stringify(data), cache: "no-store",
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(30000),
  });
  // Claimed namespaces hide nonexistent entries from readers until first publication.
  if (method === "GET" && !path.startsWith("claim/") &&
      (res.status === 404 || (res.status === 401 && !key))) return null;
  if (!res.ok) throw new Error(`同步服务暂时不可用（${res.status}）`);
  return res.json();
}

async function claim(id) {
  const result = await request(`claim/${id}`);
  if (result.namespace !== id || !/^[a-zA-Z0-9_-]{64}$/.test(result.key)) {
    throw new Error("创建邀请失败，请稍后重试。");
  }
  return result.key;
}

async function cipher(pair) {
  return crypto.subtle.importKey("raw", keyBytes(pair.secret), "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Bind each encrypted value to its calendar, channel and date. A patch changes just one day.
async function seal(key, context, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(context) }, key, encode(JSON.stringify(value)),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
}

async function open(key, context, box) {
  if (typeof box !== "string" || box.length > 2048) throw new Error("同步记录格式错误");
  const bytes = Uint8Array.from(atob(box), ch => ch.charCodeAt(0));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encode(context) }, key, bytes.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

function valid(channel, value) {
  if (value === null) return true;
  if (channel === "sleep") {
    const { level, bed, wake } = value;
    if (![0, 1, 2].includes(level)) return false;
    if (!bed) return !wake;
    return parseClock(bed) === bed && sleepLevel(bed) === level &&
      (!wake || (parseClock(wake) === wake && bed !== wake));
  }
  return typeof value.like === "boolean" && Array.isArray(value.comments) &&
    value.comments.every(text => typeof text === "string") && encode(JSON.stringify(value)).length <= 1350;
}

export class CalendarStore {
  constructor(role, invitation) {
    this.role = role;
    const own = read("pair", null);
    if (role === "lemon" && invitation && invitation.sleep !== own?.sleep) write("joined", invitation);
    const joined = role === "lemon" ? read("joined", null) : null;
    this.pair = joined || own;
    this.scope = joined ? `guest:${joined.sleep}` : "home";
    this.channel = role === "mushroom" ? "sleep" : "feedback";
  }

  data() {
    return read(this.scope, { notes: {}, sleep: {}, feedback: {}, pending: {} });
  }

  save(day, value, channel = this.channel) {
    const note = channel === "notes" && this.role === "mushroom";
    if (!note && (channel !== this.channel || !valid(channel, value))) throw new Error("无法保存这条记录");
    const data = this.data();
    if (value === null) delete data[channel][day];
    else data[channel][day] = value;
    if (!note && this.pair) data.pending[`${channel}/${day}`] = crypto.randomUUID();
    write(this.scope, data);
  }

  async invite() {
    if (this.role !== "mushroom") throw new Error("请由小香菇创建邀请");
    if (this.pair) return inviteLink(this.pair);
    const sleep = hex(16), feedback = hex(16);
    const [sleepKey, feedbackKey] = await Promise.all([claim(sleep), claim(feedback)]);
    const pair = { sleep, feedback, sleepKey, feedbackKey, secret: hex(32) };
    const data = this.data();
    for (const channel of channels) {
      for (const day of Object.keys(data[channel])) data.pending[`${channel}/${day}`] = crypto.randomUUID();
    }
    write(this.scope, data);
    write("pair", pair);
    this.pair = pair;
    return inviteLink(pair);
  }

  async upload(channel, month, snapshot, key) {
    const id = this.pair[channel];
    const writeKey = this.pair[channel + "Key"];
    if (!writeKey) throw new Error("没有该角色的写入权限");
    const path = `${id}/${month}`;
    const changes = Object.keys(snapshot.pending).filter(name => name.startsWith(`${channel}/${month}-`));
    const body = {};
    for (const name of changes) {
      const day = name.split("/")[1];
      body[day.slice(-2)] = await seal(key, `${id}/${day}`, snapshot[channel][day] ?? null);
    }
    const existing = await request(path, "GET", writeKey);
    await request(path, existing ? "PATCH" : "POST", writeKey, body);
    // Only ciphertext is readable. Readers never receive the other channel's write key.
    await request(`visibility/${path}`, "PUT", writeKey, { public_read: true });
    const current = this.data();
    for (const name of changes) {
      if (snapshot.pending[name] === current.pending[name]) delete current.pending[name];
    }
    write(this.scope, current);
  }

  async download(channel, month, key) {
    const id = this.pair[channel];
    const result = await request(`${id}/${month}`);
    if (!result) return;
    const changes = {};
    for (const [suffix, box] of Object.entries(result)) {
      if (!/^(0[1-9]|[12]\d|3[01])$/.test(suffix)) continue;
      const day = `${month}-${suffix}`;
      const value = await open(key, `${id}/${day}`, box);
      if (!valid(channel, value)) throw new Error("同步记录格式错误");
      changes[day] = value;
    }
    const current = this.data();
    for (const [day, value] of Object.entries(changes)) {
      if (current.pending[`${channel}/${day}`]) continue;
      if (value === null) delete current[channel][day];
      else current[channel][day] = value;
    }
    if (JSON.stringify(current) !== JSON.stringify(this.data())) write(this.scope, current);
  }

  async sync(month) {
    if (!this.pair) return;
    const run = async () => {
      const key = await cipher(this.pair);
      const snapshot = this.data();
      const groups = new Set(Object.keys(snapshot.pending).map(name => name.slice(0, -3)));
      for (const group of groups) {
        const [channel, pendingMonth] = group.split("/");
        await this.upload(channel, pendingMonth, snapshot, key);
      }
      await Promise.all(channels.map(channel => this.download(channel, month, key)));
    };
    // A second tab should not upload a stale snapshot after a newer save.
    if (navigator.locks) await navigator.locks.request(prefix + this.scope, run);
    else await run();
  }
}
