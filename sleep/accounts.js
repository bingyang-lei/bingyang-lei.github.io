import { parseClock, sleepLevel } from "./calendar.js";

export const loginSlot = "sleep-plan:v2:login";
const prefix = "sleep-plan:v2:";
const encoder = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));
const hex = buf => Array.from(new Uint8Array(buf), n => n.toString(16).padStart(2, "0")).join("");
const digest = async s => hex(await crypto.subtle.digest("SHA-256", encoder.encode(s)));
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const empty = () => ({ sleep: {}, notes: {}, sharedNotes: {}, feedback: {}, pending: {} });
const read = (name, fallback) => JSON.parse(localStorage.getItem(name) || "null") ?? fallback;
const write = (name, value) => localStorage.setItem(name, JSON.stringify(value));

async function aes(secret) {
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("密钥无效，请重新登录。");
  return crypto.subtle.importKey("raw", Uint8Array.from(secret.match(/../g), s => parseInt(s, 16)),
    "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encrypt(key, context, value) {
  const iv = random(12);
  const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    key, encoder.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)));
}

async function decrypt(key, context, ciphertext) {
  const bytes = Uint8Array.from(atob(ciphertext), c => c.charCodeAt(0));
  const decoded = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(context),
  }, key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(decoded));
}

let endpoint;
async function serviceURL() {
  if (endpoint) return endpoint;
  if (["127.0.0.1", "localhost"].includes(location.hostname)) return "http://127.0.0.1:8787/v1";
  const response = await fetch("https://www.haodilei.top/sleep/account-api.json", {
    cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("账号服务尚未配置。请保留旧版记录，稍后再试。");
  const { api } = await response.json();
  if (!/^https:\/\/(sleep-accounts\.[a-z0-9-]+\.workers\.dev|sleep-api\.haodilei\.top)\/v1$/.test(api)) {
    throw new Error("账号服务地址无效。");
  }
  endpoint = api;
  return api;
}

export class APIError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function request(body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(await serviceURL(), {
    method: "POST", headers, body: JSON.stringify(body), cache: "no-store", credentials: "omit",
    redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  if (!response.ok) throw new APIError(data.error || "服务暂时不可用。", response.status);
  return data;
}

function checkValue(field, value) {
  if (value === null) return;
  let ok = false;
  if (field === "sleep") {
    const { level, bed, wake } = value;
    ok = [0, 1, 2].includes(level) && (!bed ? !wake :
      parseClock(bed) === bed && sleepLevel(bed) === level && (!wake || parseClock(wake) === wake && wake !== bed));
  } else if (field === "sharedNotes") {
    ok = typeof value === "string" && value.length <= 300 && encoder.encode(JSON.stringify(value)).length <= 1200;
  } else if (field === "feedback") {
    ok = typeof value.like === "boolean" && Array.isArray(value.comments) &&
      value.comments.every(s => typeof s === "string") && encoder.encode(JSON.stringify(value)).length <= 1800;
  }
  if (!ok) throw new Error("这条记录格式不正确，未保存。");
}

// Derive independent keys: the API receives only the login proof. The calendar
// key can be shared, never the key used to unlock this account's invitations.
export async function signIn(name, password, register) {
  name = name.trim().normalize("NFKC").toLowerCase();
  if (!/^[a-z0-9_\-\u4e00-\u9fff]{2,24}$/.test(name)) throw new Error("账号需 2–24 个中文、字母、数字、下划线或短横线。");
  if ([...password].length < 6 || password.length > 128) throw new Error("密码长度需为 6–128 个字符，可以只用数字。");
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const root = hex(await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: encoder.encode(`sleep-account-v2:${name}`), iterations: 600000, hash: "SHA-256",
  }, material, 256));
  const [proof, vault, calendar] = await Promise.all(["auth", "vault", "calendar"].map(k => digest(k + ":" + root)));
  const result = await request({ op: register ? "register" : "login", name, proof });
  const session = { id: result.id, name: result.name, token: result.token, vault, calendar };
  write(loginSlot, session);
  const account = new Account(session);
  account.partner = result.partner;
  return account;
}

async function invitationKey(text) {
  const code = text.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== 24 || ![...code].every(c => alphabet.includes(c))) throw new Error("请填写完整的 24 位邀请码。");
  return digest("invite:" + code);
}

export class Account {
  static resume() {
    const session = read(loginSlot, null);
    return session ? new Account(session) : null;
  }

  constructor(session) {
    this.session = session;
    this.id = session.id;
    this.name = session.name;
    this.slot = `${prefix}mine:${this.id}`;
    this.partner = null;
    this.live = null;
    this.generation = 0;
    this.key = aes(session.calendar);
  }

  active() { return read(loginSlot, null)?.token === this.session.token; }

  async api(body) {
    if (!this.active()) throw new APIError("登录账号已变更。", 401);
    const result = await request(body, this.session.token);
    if (!this.active()) throw new APIError("登录账号已变更。", 401);
    return result;
  }

  forget() {
    this.clearRemote();
    this.partner = null;
    if (this.active()) localStorage.removeItem(loginSlot);
  }

  async logout() {
    try { await this.api({ op: "logout" }); }
    finally { this.forget(); }
  }

  clearRemote() {
    this.generation++;
    this.live = null;
  }

  async status() {
    const generation = this.generation;
    const profile = await this.api({ op: "status" });
    if (this.generation !== generation) return;
    if (profile.partner?.bond !== this.partner?.bond) this.clearRemote();
    this.partner = profile.partner;
  }

  async envelope(secret) {
    return {
      code: await digest("lookup:" + secret),
      wrapped: await encrypt(await aes(this.session.vault), `invite:${this.id}`, secret),
      gift: await encrypt(await aes(secret), `calendar:${this.id}`, this.session.calendar),
    };
  }

  async invite() {
    const text = Array.from(random(24), n => alphabet[n & 31]).join("");
    await this.api({ op: "invite", ...await this.envelope(await invitationKey(text)) });
    return text.match(/.{4}/g).join("-");
  }

  async preview(text) {
    const secret = await invitationKey(text);
    return this.api({ op: "preview", code: await digest("lookup:" + secret) });
  }

  async join(text, inviter) {
    const result = await this.api({ op: "join", inviter, ...await this.envelope(await invitationKey(text)) });
    this.clearRemote();
    this.partner = result.partner;
  }

  async unlink(bond, confirm) {
    await this.api({ op: "unlink", bond, confirm });
    this.clearRemote();
    this.partner = null;
  }

  mine() { return read(this.slot, empty()); }

  // Partner content and reactions are not persisted. Never fall back to my
  // calendar in supervisor mode, even if a read fails or a binding disappears.
  data(role) {
    if (role === "lemon") return this.live?.role === role ? this.live.data : empty();
    const mine = this.mine();
    if (this.live?.role === role) mine.feedback = this.live.data.feedback;
    return mine;
  }

  save(day, value, channel) {
    if (!this.active()) throw new Error("请重新登录。");
    const data = this.mine();
    const field = channel === "notes" ? "sharedNotes" : "sleep";
    const next = channel === "notes" ? value.sharedNote || null : value;
    checkValue(field, next);
    if (channel === "notes") {
      if (value.privateNote) data.notes[day] = value.privateNote;
      else delete data.notes[day];
    }
    if ((data[field][day] ?? null) !== next) {
      if (next === null) delete data[field][day];
      else data[field][day] = next;
      data.pending[field + "/" + day] = crypto.randomUUID();
    }
    write(this.slot, data);
  }

  async sendChanges(items, op) {
    const key = await this.key;
    for (let i = 0; i < items.length; i += 80) {
      const batch = items.slice(i, i + 80);
      const changes = await Promise.all(batch.map(async ({ field, day, value }) => ({
        field, day, payload: value == null ? null : await encrypt(key, `${this.id}/${field}/${day}`, value),
      })));
      await this.api({ op, changes });
      if (op === "save") {
        const current = this.mine();
        for (const { name, version } of batch) {
          if (current.pending[name] === version) delete current.pending[name];
        }
        write(this.slot, current);
      }
    }
  }

  async flush() {
    const run = async () => {
      const mine = this.mine();
      const items = Object.entries(mine.pending).map(([name, version]) => {
        const [field, day] = name.split("/");
        return { field, day, value: mine[field][day], name, version };
      });
      if (items.length) await this.sendChanges(items, "save");
    };
    if (navigator.locks) await navigator.locks.request(this.slot, run);
    else await run();
  }

  async month(month, role) {
    const generation = this.generation;
    const bond = this.partner?.bond;
    await this.flush();
    const response = await this.api({ op: "month", month, role, bond });
    if (generation !== this.generation) return false;
    const peer = response.partner;
    const target = role === "lemon" ? peer.id : this.id;
    const data = empty(), versions = {};
    let key = await this.key, pairKey;
    if (peer) {
      const secret = await decrypt(await aes(this.session.vault), `invite:${this.id}`, peer.wrapped);
      pairKey = await aes(secret);
      if (role === "lemon") key = await aes(await decrypt(pairKey, `calendar:${peer.id}`, peer.gift));
    }
    for (const { day, field, payload } of response.nights) {
      const value = payload === null ? null : await decrypt(key, `${target}/${field}/${day}`, payload);
      checkValue(field, value);
      if (value !== null) data[field][day] = value;
    }
    for (const { day, version, payload } of response.reactions) {
      versions[day] = version;
      if (!payload) continue;
      const value = await decrypt(pairKey, `${peer.bond}/${target}/${day}`, payload);
      checkValue("feedback", value);
      data.feedback[day] = value;
    }
    if (generation !== this.generation || !this.active()) return false;
    if (role === "mushroom") {
      const mine = this.mine();
      for (const { day, field } of response.nights) {
        if (mine.pending[`${field}/${day}`]) continue;
        if (data[field][day] !== undefined) mine[field][day] = data[field][day];
        else delete mine[field][day];
      }
      write(this.slot, mine);
    }
    this.partner = peer;
    this.live = { role, month, data, versions, pairKey, target, bond: peer?.bond };
    return true;
  }

  async react(day, value, bond, version) {
    const live = this.live;
    if (!live || live.role !== "lemon" || !bond || live.bond !== bond || !day.startsWith(live.month)) {
      throw new Error("请联网刷新对方月历后再评论。");
    }
    checkValue("feedback", value);
    const payload = value === null ? null : await encrypt(live.pairKey, `${bond}/${live.target}/${day}`, value);
    await this.api({ op: "react", bond, day, version, payload });
  }

  legacy() {
    const owner = localStorage.getItem(prefix + "imported");
    if (owner && owner !== this.id) return null;
    const old = read("sleep-plan:v1:home", null);
    if (!old) return null;
    const days = new Set(["notes", "sleep", "sharedNotes"].flatMap(f => Object.keys(old[f] || {})));
    return days.size ? { days: days.size, old, imported: !!owner } : null;
  }

  async importLegacy() {
    const legacy = this.legacy();
    if (!legacy || !this.active()) throw new Error("没有可以导入的旧版记录。");
    await this.flush();
    const items = [];
    // Import only the owner's own entries; never copy a guest calendar, former
    // partner's responses or the old invitation/permissions into the account.
    for (const field of ["sleep", "sharedNotes"]) {
      for (const [day, value] of Object.entries(legacy.old[field] || {})) {
        checkValue(field, value);
        items.push({ field, day, value });
      }
    }
    await this.sendChanges(items, "import");
    const mine = this.mine();
    for (const [day, text] of Object.entries(legacy.old.notes || {})) mine.notes[day] ??= text;
    write(this.slot, mine);
    localStorage.setItem(prefix + "imported", this.id);
  }
}
