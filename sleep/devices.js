// Local-to-local device setup. The encrypted packet and its unlock code are
// displayed separately. Neither is uploaded or appended to the invitation URL.
const prefix = "sleep-device-v1.";
const utf8 = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));
const lifetime = 15 * 60 * 1000;

async function derive(pin, salt) {
  const material = await crypto.subtle.importKey("raw", utf8.encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function ownerFields(pair) {
  const { sleep, feedback, secret, sleepKey, feedbackKey } = pair;
  if (![sleep, feedback].every(x => typeof x === "string" && /^[a-f0-9]{32}$/.test(x)) ||
      sleep === feedback || typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret) ||
      ![sleepKey, feedbackKey].every(x => typeof x === "string" && /^[\w-]{64}$/.test(x))) {
    throw new Error("需要小香菇的原设备授权。");
  }
  return { sleep, feedback, secret, sleepKey, feedbackKey };
}

export async function issueDevicePacket(owner) {
  if (owner.role !== "mushroom" || !owner.pair) throw new Error("请先创建双人月历。");
  if (Object.keys(owner.data().pending).length) throw new Error("请等原设备同步成功后再添加设备。");
  const salt = random(16), iv = random(12);
  const pin = Array.from(random(8), n => n.toString(16).padStart(2, "0")).join("");
  const key = await derive(pin, salt);
  const payload = JSON.stringify({ pair: ownerFields(owner.pair), created: Date.now() });
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8.encode(prefix) }, key, utf8.encode(payload),
  );
  return {
    packet: prefix + btoa(String.fromCharCode(...salt, ...iv, ...new Uint8Array(bytes))),
    pin: pin.match(/.{4}/g).join(" "),
  };
}

export async function unlockDevicePacket(packet, pin) {
  packet = packet.replace(/\s/g, "");
  pin = pin.replace(/\s/g, "").toLowerCase();
  if (!packet.startsWith(prefix) || packet.length > 1200 || !/^[a-f0-9]{16}$/.test(pin)) {
    throw new Error("请粘贴小香菇的设备密文，并输入 16 位解锁码。");
  }
  let data;
  try {
    const bytes = Uint8Array.from(atob(packet.slice(prefix.length)), ch => ch.charCodeAt(0));
    const key = await derive(pin, bytes.slice(0, 16));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(16, 28), additionalData: utf8.encode(prefix) }, key, bytes.slice(28),
    );
    data = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error("设备密文或解锁码不正确，请核对原设备。");
  }
  const age = Date.now() - data.created;
  if (!Number.isFinite(age) || age < -60000 || age > lifetime) throw new Error("授权已过期，请重新生成并检查设备时间。");
  return ownerFields(data.pair);
}
