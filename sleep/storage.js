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
  const url = location.hostname === "appassets.androidplatform.net"
    ? new URL("https://www.haodilei.top/sleep/")
    : new URL(location.pathname, location.origin);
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
  if (channel === "sharedNotes") {
    return typeof value === "string" && value.length <= 300 && encode(JSON.stringify(value)).length <= 1200;
  }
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
  static connectOwner(pair) {
    const owner = new CalendarStore("mushroom");
    if (owner.pair?.sleep === pair.sleep) return;
    if (owner.pair) throw new Error("这台设备已绑定另一份月历，不会覆盖。");
    const local = owner.data();
    if (["sleep", "feedback", "sharedNotes", "notes", "pending"].some(field => Object.keys(local[field]).length)) {
      throw new Error("本机已有小香菇记录，为避免覆盖，请在尚未开始打卡的新设备上连接。");
    }
    write("pair", pair);
  }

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
    // Existing v1 notes stay private. Only new, explicitly shared text can be uploaded.
    return { sharedNotes: {}, ...read(this.scope, { notes: {}, sleep: {}, feedback: {}, pending: {} }) };
  }

  save(day, value, channel = this.channel) {
    const data = this.data();
    let sync = !!this.pair;
    if (channel === "notes" && this.role === "mushroom") {
      const { privateNote, sharedNote } = value;
      if (typeof privateNote !== "string" || typeof sharedNote !== "string" || !valid("sharedNotes", sharedNote)) {
        throw new Error("无法保存留言");
      }
      sync = sync && sharedNote !== (data.sharedNotes[day] || "");
      if (privateNote) data.notes[day] = privateNote;
      else delete data.notes[day];
      if (sharedNote) data.sharedNotes[day] = sharedNote;
      else delete data.sharedNotes[day];
    } else {
      if (channel !== this.channel || !valid(channel, value)) throw new Error("无法保存这条记录");
      if (value === null) delete data[channel][day];
      else data[channel][day] = value;
    }
    if (sync) {
      const name = `${this.channel}/${day}`;
      if (this.channel === "sleep") {
        // A second device may have changed the other field since our last refresh.
        // No field mask means both fields, including pending uploads from v2.
        data.changed ??= {};
        const field = channel === "notes" ? "sharedNotes" : "sleep";
        if (!data.pending[name]) data.changed[day] = field;
        else if (data.changed[day] !== field) delete data.changed[day];
      }
      data.pending[name] = crypto.randomUUID();
    }
    write(this.scope, data);
    return sync;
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
    for (const day of Object.keys(data.sharedNotes)) data.pending[`sleep/${day}`] = crypto.randomUUID();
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
    const existing = await request(path, "GET", writeKey);
    const body = {};
    for (const name of changes) {
      const day = name.split("/")[1];
      const suffix = day.slice(-2);
      const changed = channel === "sleep" && snapshot.changed?.[day];
      if (changed !== "sharedNotes") {
        body[suffix] = await seal(key, `${id}/${day}`, snapshot[channel][day] ?? null);
      }
      // Separate fields let older clients ignore messages and keep check-ins independent.
      // An encrypted null withdraws an earlier message from the other browser's cache.
      const field = `note-${suffix}`;
      if (channel === "sleep" && changed !== "sleep" && (changed || snapshot.sharedNotes[day] || existing?.[field])) {
        body[field] = await seal(key, `${id}/note-${day}`, snapshot.sharedNotes[day] ?? null);
      }
    }
    await request(path, existing ? "PATCH" : "POST", writeKey, body);
    // Only ciphertext is readable. Readers never receive the other channel's write key.
    await request(`visibility/${path}`, "PUT", writeKey, { public_read: true });
    const current = this.data();
    for (const name of changes) {
      if (snapshot.pending[name] === current.pending[name]) {
        delete current.pending[name];
        if (channel === "sleep" && current.changed) delete current.changed[name.split("/")[1]];
      }
    }
    write(this.scope, current);
  }

  async download(channel, month, key) {
    const id = this.pair[channel];
    const result = await request(`${id}/${month}`);
    if (!result) return;
    const changes = [];
    for (const [suffix, box] of Object.entries(result)) {
      const match = /^(note-)?(0[1-9]|[12]\d|3[01])$/.exec(suffix);
      if (!match || (match[1] && channel !== "sleep")) continue;
      const day = `${month}-${match[2]}`;
      const field = match[1] ? "sharedNotes" : channel;
      const value = await open(key, `${id}/${match[1] || ""}${day}`, box);
      if (!valid(field, value)) throw new Error("同步记录格式错误");
      changes.push({ day, field, value });
    }
    const current = this.data();
    for (const { day, field, value } of changes) {
      if (current.pending[`${channel}/${day}`]) continue;
      if (value === null) delete current[field][day];
      else current[field][day] = value;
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
