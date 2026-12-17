import { duration, levels, localDay, monthGrid, monthlyImage, parseClock, shiftMonth, sleepLevel, statistics, week } from "./calendar.js";
import { CalendarStore, inviteLink, parseInvitation } from "./storage.js?v=3";
import { issueDevicePacket, unlockDevicePacket } from "./devices.js?v=3";

const $ = id => document.getElementById(id);
const choices = [...$("choices").children];
const modal = $("modal");
const icon = id => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
const initialHint = $("hint").textContent;
let invitation, store, today = localDay(), selected = localDay(-1);
let toastTimer, syncTask, syncAgain, lastSync = 0;

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3200);
}

function chooseRole() {
  store = null;
  lastSync = 0;
  $("content").replaceChildren();
  $("form").onsubmit = null;
  $("plan").hidden = $("switch").hidden = $("toast").hidden = true;
  $("welcome").hidden = false;
  if (location.hash.startsWith("#join=")) {
    invitation = parseInvitation(location.hash);
    history.replaceState(null, "", location.pathname);
    if (!invitation) toast("邀请链接不完整，请让小香菇重新发送。");
  }
  $("hint").classList.toggle("invited", !!invitation);
  $("connect").hidden = !!invitation;
  $("hint").textContent = invitation ? "收到小香菇的邀请，选择「小柠檬」查看共享月历。" : initialHint;
}

function enter(role) {
  try {
    store = new CalendarStore(role, invitation);
    store.data();
  } catch {
    store = null;
    return toast("无法读取本机记录，请检查浏览器的网站存储权限。");
  }
  if (role === "lemon") invitation = null;
  $("identity").textContent = role === "lemon" ? "小柠檬" : "小香菇";
  $("plan").hidden = $("switch").hidden = false;
  $("welcome").hidden = true;
  today = localDay();
  $("sync").classList.remove("error");
  $("sync").textContent = role === "lemon" ? "仅本机 · 尚未配对" : "凌晨入睡记在前一晚";
  select(localDay(-1));
}

function select(day) {
  const changed = selected.slice(0, 7) !== day.slice(0, 7);
  selected = day > today ? today : day;
  draw();
  if (store.pair && (changed || !lastSync)) synchronize();
}

function monthText(month) {
  return `${month.slice(0, 4)} 年 ${+month.slice(5, 7)} 月`;
}

function dayText(day) {
  return `${+day.slice(5, 7)} 月 ${+day.slice(-2)} 日`;
}

function setStrip(id, value, hint) {
  const node = $(id).querySelector("span");
  node.textContent = value || hint;
  node.classList.toggle("empty", !value);
}

function draw() {
  if (!store) return;
  const { sleep, feedback, notes, sharedNotes } = store.data();
  const month = selected.slice(0, 7);
  const { days, offset, rows } = monthGrid(month);
  const author = store.role === "mushroom";
  $("month").textContent = monthText(month);
  $("prev").disabled = month <= "1000-01";
  $("next").disabled = month >= today.slice(0, 7);
  const totals = statistics(days, sleep);
  document.querySelectorAll("#stats b").forEach((b, i) => { b.textContent = totals[i]; });

  const grid = $("days");
  const focused = grid.contains(document.activeElement);
  grid.classList.toggle("six", rows === 6);
  grid.replaceChildren();
  for (let i = 0; i < offset; i++) grid.append(document.createElement("span"));
  for (const day of days) {
    const status = levels[sleep[day]?.level];
    const liked = feedback[day]?.like;
    const commented = feedback[day]?.comments.length > 0;
    const shared = sharedNotes[day];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.disabled = day > today;
    btn.dataset.day = day;
    btn.setAttribute("aria-pressed", day === selected);
    const markers = [liked && "小柠檬点赞", commented && "小柠檬评论", shared && "小香菇留言", author && notes[day] && "私人备注"].filter(Boolean);
    btn.setAttribute("aria-label", [dayText(day), status?.name || "未打卡", ...markers].join("，"));
    if (markers.length) btn.title = markers.join(" · ");
    if (day === today) btn.setAttribute("aria-current", "date");
    if (status) {
      btn.classList.add("recorded", status.color);
      btn.innerHTML = icon(status.icon);
    }
    btn.append(String(+day.slice(-2)));
    if (author && notes[day]) btn.classList.add("marked");
    if (liked) btn.insertAdjacentHTML("beforeend", '<svg class="reply" aria-hidden="true"><use href="#heart"/></svg>');
    if (commented || shared) btn.insertAdjacentHTML("beforeend", '<svg class="chat" aria-hidden="true"><use href="#bubble"/></svg>');
    grid.append(btn);
  }
  if (focused) grid.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  const bed = sleep[selected];
  const reply = feedback[selected];
  const weekday = week[(offset + Number(selected.slice(-2)) - 1) % 7];
  const when = selected === today ? "今晚" : selected === localDay(-1) ? "昨晚" : `周${weekday}`;
  $("date").textContent = `${dayText(selected)}  ·  ${when}`;
  $("state").hidden = author && !!bed;
  $("state").textContent = bed ? levels[bed.level].name : "未记录";
  $("clear").hidden = !author || !bed;
  choices.forEach((button, index) => {
    button.disabled = !author;
    button.setAttribute("aria-pressed", bed?.level === index);
  });
  $("time").disabled = !author;
  let label = "";
  if (bed?.bed) {
    label = bed.wake ? `${bed.bed} – ${bed.wake}   ·   ${duration(bed.bed, bed.wake)}` : `${bed.bed} 入睡 · 待补起床时间`;
  }
  setStrip("time", label, author ? "点击填写入睡和起床时间" : "小香菇还没有填写具体时间");
  $("note").hidden = !author;
  $("comment").hidden = author;
  const shared = sharedNotes[selected];
  const preview = shared ? `给小柠檬：${shared}` : notes[selected] && `仅自己：${notes[selected]}`;
  setStrip("note", author && preview, "写给小柠檬，或只留给自己");
  $("comment").querySelector("strong").textContent = shared ? "小香菇说" : "我的评论";
  setStrip("comment", shared || reply?.comments.at(-1), "点击给小香菇写评论");
  $("share").textContent = store.pair ? "双人同步" : author ? "邀请小柠檬" : "如何同步";
  $("feedback").classList.toggle("active", !!reply?.like);
  $("feedback").querySelector("use").setAttribute("href", reply?.like ? "#heart" : "#bubble");
  const count = days.filter(d => feedback[d] || sharedNotes[d]).length;
  $("feedback").querySelector("span").textContent = author ? `双人互动${count ? "  " + count : ""}` : "点赞和评论";
}

function synchronize() {
  if (!store?.pair) return;
  if (syncTask) {
    syncAgain = true;
    return;
  }
  const active = store;
  const dirty = Object.keys(active.data().pending).length > 0;
  if (dirty || !lastSync || $("sync").classList.contains("error")) {
    $("sync").textContent = dirty ? "已存本机 · 同步中" : "正在同步…";
  }
  lastSync = Date.now();
  syncTask = active.sync(selected.slice(0, 7)).then(() => {
    if (store !== active) return;
    $("sync").classList.remove("error");
    $("sync").textContent = "已同步 · 凌晨记前一晚";
    draw();
  }).catch(() => {
    if (store !== active) return;
    $("sync").classList.add("error");
    $("sync").textContent = dirty ? "已存本机 · 待同步" : "同步失败 · 显示缓存";
  }).finally(() => {
    syncTask = null;
    if (syncAgain) {
      syncAgain = false;
      synchronize();
    }
  });
}

function commit(value, message, channel) {
  let sync;
  try {
    sync = store.save(selected, value, channel);
  } catch {
    throw new Error("未保存，请检查本机存储空间或浏览器权限。");
  }
  draw();
  toast(store.role === "lemon" && !store.pair ? `${message}（仅本机）` : message);
  if (sync) synchronize();
}

function dialog(title, html, action, submit) {
  $("dialog-title").textContent = title;
  $("content").innerHTML = html;
  $("warning").textContent = "";
  $("save").textContent = action;
  $("save").disabled = false;
  $("save").hidden = !submit;
  $("cancel").textContent = submit ? "取消" : "关闭";
  $("form").onsubmit = async event => {
    event.preventDefault();
    if (!submit || $("save").disabled) return;
    $("save").disabled = true;
    $("warning").textContent = "";
    try {
      if (await submit() !== false) modal.close();
    } catch (err) {
      $("warning").textContent = err.message;
    } finally {
      $("save").disabled = false;
    }
  };
  if (!modal.open) modal.showModal();
}

function quick(level) {
  if (store.role !== "mushroom") return;
  const previous = store.data().sleep[selected];
  if (previous?.level === level) return;
  const set = () => commit({ level }, `已记录 · ${levels[level].name}`);
  if (previous?.bed) {
    dialog("修改打卡", "<p>改为快速打卡后，将清除这晚的具体时间，备注和评论会保留。</p>", "确认修改", set);
  } else {
    try { set(); } catch (err) { toast(err.message); }
  }
}

function editTimes() {
  if (store.role !== "mushroom") return;
  const current = store.data().sleep[selected];
  dialog(`${dayText(selected)}晚  ·  睡眠时间`, `
    <p>使用 24 小时制，凌晨入睡记在所选夜晚。</p>
    <div class="inline">
      <label>入睡时间<input id="bed" maxlength="5" placeholder="-- : --" autocomplete="off"></label>
      <label>起床时间（可稍后补）<input id="wake" maxlength="5" placeholder="-- : --" autocomplete="off"></label>
    </div>
    <p id="duration"></p>
    <p>起床按入睡后的下一次该时刻计算，时长小于 24 小时。</p>`, "保存时间", () => {
    const bed = parseClock($("bed").value), wake = parseClock($("wake").value);
    if (!bed || ($("wake").value.trim() && !wake)) throw new Error("请填写有效的 24 小时时间，例如 23:40 或 0740。");
    if (bed === wake) throw new Error("入睡和起床时间不能相同。");
    commit({ bed, wake, level: sleepLevel(bed) }, "睡眠时间已保存");
  });
  function preview() {
    const bed = parseClock($("bed").value), wake = parseClock($("wake").value);
    if (!bed) {
      $("duration").textContent = "输入入睡时间，例如 23:40";
      return;
    }
    const length = wake === bed ? "入睡和起床时间不能相同" : wake ? `睡眠 ${duration(bed, wake)}` : "可先保存入睡时间";
    $("duration").textContent = `${levels[sleepLevel(bed)].name}  ·  ${length}`;
  }
  for (const field of ["bed", "wake"]) {
    $(field).value = current?.[field] || "";
    $(field).oninput = preview;
    $(field).onblur = () => { $(field).value = parseClock($(field).value) || $(field).value; };
  }
  preview();
  $("bed").select();
}

function editNote() {
  if (store.role !== "mushroom") return;
  const { notes, sharedNotes } = store.data();
  dialog(`${dayText(selected)}晚  ·  留言与备注`, `
    <div class="note-field">
      <div class="line">
        <label for="memo">${icon("write")}仅自己可见</label>
        <button type="button" id="erase" class="text" aria-label="清空私人备注">清空</button>
      </div>
      <textarea id="memo" rows="3" maxlength="1000" placeholder="只留给自己，保存在当前设备"></textarea>
    </div>
    <div class="note-field">
      <div class="line">
        <label for="shared-memo">${icon("bubble")}小柠檬可见</label>
        <button type="button" id="erase-shared" class="text" aria-label="清空共享留言">清空</button>
      </div>
      <textarea id="shared-memo" rows="3" maxlength="300" placeholder="想对小柠檬说的话……"></textarea>
      <p>${store.pair ? "保存后同步给小柠檬，清空并保存可移除这条留言。" : "本机切换角色可见，配对后会同步给小柠檬。"}</p>
    </div>`, "保存", () => {
    const privateNote = $("memo").value.trim();
    const sharedNote = $("shared-memo").value.trim();
    commit({ privateNote, sharedNote }, "留言与备注已保存", "notes");
  });
  $("memo").value = notes[selected] || "";
  $("shared-memo").value = sharedNotes[selected] || "";
  $("erase").onclick = () => { $("memo").value = ""; $("memo").focus(); };
  $("erase-shared").onclick = () => { $("shared-memo").value = ""; $("shared-memo").focus(); };
  $("memo").focus();
}

function interactions() {
  const supervisor = store.role === "lemon";
  const { feedback, sharedNotes } = store.data();
  const current = feedback[selected];
  let like = !!current?.like;
  const show = supervisor ? [selected] : monthGrid(selected.slice(0, 7)).days
    .filter(d => feedback[d] || sharedNotes[d]).sort((a, b) => a === selected ? -1 : b === selected ? 1 : b.localeCompare(a));
  const title = supervisor ? `${dayText(selected)}晚  ·  点赞和评论` : `双人互动  ·  ${monthText(selected)}`;
  dialog(title, `
    <div id="messages"></div>
    ${supervisor ? `<button id="like" type="button">${icon("heart")}<span></span></button>
      <textarea id="message" rows="3" maxlength="300" aria-label="评论" placeholder="给小香菇写一句鼓励吧……"></textarea>` : ""}`,
  supervisor ? "发送" : "", supervisor ? () => {
    const text = $("message").value.trim();
    const comments = [...(store.data().feedback[selected]?.comments || [])];
    if (!text && like === !!current?.like) throw new Error("请写下评论或点个赞。");
    if (text) comments.push(text);
    if (new TextEncoder().encode(JSON.stringify(comments)).length > 1300) throw new Error("这晚的评论太长了，请精简一下。");
    commit(like || comments.length ? { like, comments } : null, text ? "评论已保存" : like ? "已点赞" : "已取消点赞");
  } : null);
  function addMessage(date, sender, text) {
    const item = document.createElement("article");
    const label = document.createElement("b");
    label.textContent = `${dayText(date)}晚  ·  ${sender}`;
    item.append(label, text);
    $("messages").append(item);
  }
  for (const date of show) {
    const reply = feedback[date];
    if (sharedNotes[date]) addMessage(date, "小香菇", sharedNotes[date]);
    if (reply) addMessage(date, reply.like ? "小柠檬  ♥ 点赞" : "小柠檬", reply.comments.join("\n"));
  }
  if (!supervisor && !show.length) $("messages").textContent = "这个月还没有留言、点赞或评论。";
  if (supervisor) {
    function mark() {
      $("like").setAttribute("aria-pressed", like);
      $("like").querySelector("span").textContent = like ? "已点赞" : "点赞";
    }
    $("like").onclick = () => { like = !like; mark(); };
    mark();
    $("message").focus();
  }
}

async function copyText(input, message) {
  try {
    await navigator.clipboard.writeText(input.value);
    toast(message);
  } catch {
    input.focus();
    input.select();
    throw new Error("已选中内容，请长按复制，或使用 ⌘C / Ctrl+C。");
  }
}

function pasteInvite() {
  dialog("小柠檬 · 加入月历", `
    <p>粘贴小香菇发来的完整邀请链接。只会获得查看、点赞和评论权限。</p>
    <textarea id="paste-invite" aria-label="小柠檬邀请链接" rows="3" autocomplete="off" spellcheck="false"
      placeholder="https://www.haodilei.top/sleep/#join=…"></textarea>`, "加入月历", () => {
    const raw = $("paste-invite").value.replace(/\s/g, "");
    const parsed = parseInvitation(raw.slice(raw.indexOf("#")));
    if (!parsed) throw new Error("邀请链接不完整，请重新复制。");
    invitation = parsed;
    enter("lemon");
  });
}

function addDevice() {
  const owner = store;
  dialog("小香菇 · 添加我的设备", `
    <p>仅用于把自己的打卡权限添加到另一台设备。新设备也能查看和修改这份月历，私人备注仍只留在原设备。</p>
    <p>请勿把设备密文和解锁码交给他人。给小柠檬请使用普通邀请链接。</p>`, "生成设备密文", async () => {
    const form = $("form").onsubmit;
    const { packet, pin } = await issueDevicePacket(owner);
    if (!modal.open || store !== owner || $("form").onsubmit !== form) return false;
    dialog("在自己的新设备上接入", `
      <p>新设备首页点「接入小香菇原月历」。复制下方密文到新设备，再手动输入解锁码。请在 15 分钟内完成。</p>
      <textarea id="device-packet" aria-label="设备密文" readonly rows="3" spellcheck="false"></textarea>
      <p>解锁码仅在自己的设备上输入，不要与密文一起发送。</p>
      <output id="device-pin"></output>`, "复制设备密文", async () => {
      await copyText($("device-packet"), "设备密文已复制");
      $("save").textContent = "已复制，再次复制";
      return false;
    });
    $("device-packet").value = packet;
    $("device-pin").textContent = pin;
    $("cancel").textContent = "完成";
    return false;
  });
}

function connectOwner() {
  dialog("小香菇 · 接入原月历", `
    <p>先在原设备选择小香菇，进入「双人同步 → 添加我的设备」。没有配对时，先点「邀请小柠檬」创建月历。</p>
    <label>设备密文<textarea id="device-packet" rows="3" autocomplete="off" spellcheck="false"
      placeholder="请粘贴自己原设备生成的密文"></textarea></label>
    <label>解锁码<input id="unlock-pin" type="password" maxlength="19" autocomplete="off" placeholder="原设备上的 16 位解锁码"></label>
    <p>仅接入已同步的内容，不转移私人备注，也不会覆盖本机已有月历。</p>`, "接入月历", async () => {
    const form = $("form").onsubmit;
    const pair = await unlockDevicePacket($("device-packet").value, $("unlock-pin").value);
    if (!modal.open || $("form").onsubmit !== form) return false;
    CalendarStore.connectOwner(pair);
    enter("mushroom");
  });
}

function sharing() {
  if (store.role === "lemon") {
    if (!store.pair) {
      dialog("如何同步", "<p>请小香菇点「邀请小柠檬」，把链接私发给你。回到首页选「粘贴小柠檬邀请」即可加入。</p><p>加入前的本地评论不会自动发给对方。</p>", "");
    } else {
      dialog("双人同步", "<p>已连接小香菇的月历。你可以查看睡眠时间、点赞和评论，不能修改打卡或查看私人备注。</p><p>记录和评论通过 MantleDB 加密同步。离线修改会保存在本机，恢复连接后自动重试。</p>", "立即同步", synchronize);
    }
  } else if (!store.pair) {
    const owner = store;
    dialog("邀请小柠檬", `
      <p>创建后，已有和今后的打卡、睡眠时间、标为「小柠檬可见」的留言、点赞和评论会加密后通过 MantleDB 同步。私人备注只留在本机。</p>
      <p>拿到邀请链接的人可以查看月历和评论，不能改打卡。请只私发给小柠檬。</p>
      <p>清除网站或应用数据会丢失本机记录和写入权限。换设备前请先在「双人同步」中添加新设备。</p>`, "创建邀请链接", async () => {
      $("save").textContent = "正在创建…";
      try {
        await owner.invite();
      } catch {
        $("save").textContent = "重新创建";
        throw new Error("创建失败，记录仍保存在本机。请检查网络后重试。");
      }
      if (store === owner) {
        draw();
        synchronize();
        if (modal.open) sharing();
      }
      return false;
    });
  } else {
    dialog("双人同步", `
      <p>把链接私发给小柠檬。电脑上打开链接并选择「小柠檬」，或在安卓 App 首页点「粘贴小柠檬邀请」。</p>
      <input id="share-link" readonly aria-label="小柠檬专属邀请链接">
      <p>请勿公开此链接。它不含你的打卡写入权限或私人备注。</p>
      <div class="device-options">
        <button id="retry" type="button">立即同步</button>
        <button id="new-device" type="button">添加我的设备</button>
      </div>`, "复制邀请链接", () => copyText($("share-link"), "邀请链接已复制"));
    $("share-link").value = inviteLink(store.pair);
    $("retry").onclick = () => { modal.close(); synchronize(); };
    $("new-device").onclick = addDevice;
  }
}

async function report() {
  const month = selected.slice(0, 7);
  const image = monthlyImage(month, store.data().sleep);
  if (window.SleepReport) {
    try {
      const reader = new FileReader();
      reader.onload = () => window.SleepReport.savePng(reader.result.split(",")[1]);
      reader.onerror = () => toast("月报保存失败，请重试");
      reader.readAsDataURL(await image);
    } catch { toast("请更新系统 WebView 后再试。"); }
    return;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
    toast("月报已复制，不含时间、备注和评论");
  } catch {
    try {
      const a = document.createElement("a");
      a.download = `早睡月报-${month}.png`;
      a.href = URL.createObjectURL(await image);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      toast("浏览器不支持复制图片，已下载月报");
    } catch { toast("月报生成失败，请刷新后再试。"); }
  }
}

$("mushroom").onclick = () => enter("mushroom");
$("lemon").onclick = () => enter("lemon");
$("join-lemon").onclick = pasteInvite;
$("link-owner").onclick = connectOwner;
$("switch").onclick = chooseRole;
$("prev").onclick = () => select(shiftMonth(selected, -1));
$("next").onclick = () => select(shiftMonth(selected, 1));
$("yesterday").onclick = () => select(localDay(-1));
$("days").onclick = event => {
  const day = event.target.closest("button")?.dataset.day;
  if (day) select(day);
};
choices.forEach((btn, i) => { btn.onclick = () => quick(i); });
$("clear").onclick = () => {
  if (store.role !== "mushroom") return;
  dialog("清除打卡", "<p>清除这晚的打卡和睡眠时间？特殊备注、点赞和评论会保留。</p>", "确认清除", () => commit(null, "打卡已清除"));
};
$("time").onclick = editTimes;
$("note").onclick = editNote;
$("comment").onclick = $("feedback").onclick = interactions;
$("report").onclick = report;
$("share").onclick = sharing;
$("dismiss").onclick = $("cancel").onclick = () => modal.close();
modal.addEventListener("close", () => {
  if (!modal.open) {
    $("content").replaceChildren();
    $("form").onsubmit = null;
  }
});
window.addEventListener("storage", e => {
  if (e.key?.startsWith("sleep-plan:") && store) draw();
});
window.addEventListener("online", synchronize);
window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#join=")) { modal.close(); chooseRole(); }
});
function refresh() {
  if (!store || document.hidden) return;
  if (today !== localDay() && !modal.open) {
    today = localDay();
    draw();
  }
  if (Date.now() - lastSync > 15000 && !syncTask) synchronize();
}
window.addEventListener("focus", refresh);
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 20000);
chooseRole();
