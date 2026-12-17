import { duration, levels, localDay, monthGrid, monthlyImage, parseClock, shiftMonth, sleepLevel, statistics, week } from "./calendar.js";
import { Account, loginSlot, signIn } from "./accounts.js?v=4";

const $ = id => document.getElementById(id);
const choices = [...$("choices").children];
const modal = $("modal");
const icon = id => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
let account, store, registering = false, today = localDay(), selected = localDay(-1);
let toastTimer, syncTask, syncAgain, lastSync = 0;

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3200);
}

function clearDialog() {
  if (modal.open) modal.close();
  $("content").replaceChildren();
  $("form").onsubmit = null;
}

function resetView() {
  account?.clearRemote();
  clearDialog();
  store = null;
  lastSync = 0;
  $("plan").hidden = $("switch").hidden = $("toast").hidden = $("welcome").hidden = true;
  $("days").replaceChildren();
  for (const strip of ["time", "note", "comment", "feedback"]) $(strip).querySelector("span").textContent = "";
  for (const value of document.querySelectorAll("#stats b")) value.textContent = "—";
  $("sync").textContent = $("state").textContent = $("hint").textContent = "";
  $("dialog-title").textContent = $("warning").textContent = "";
  for (const choice of choices) choice.setAttribute("aria-pressed", false);
}

function authMode(create) {
  registering = create;
  $("auth-title").textContent = create ? "注册早睡计划" : "登录早睡计划";
  $("login").textContent = create ? "注册并登录" : "登录";
  $("register").textContent = create ? "已有账号？登录" : "没有账号？注册";
  $("repeat-label").hidden = !create;
  $("repeat").required = create;
  $("password").autocomplete = create ? "new-password" : "current-password";
  $("repeat").value = $("password").value = $("auth-error").textContent = "";
  $("auth-hint").textContent = create ? "请保管好密码。月历在本机加密，忘记密码无法找回。"
    : "在此设备保持登录。使用公共电脑时请在离开前退出。";
}

function showLogin(message = "") {
  resetView();
  account = null;
  $("auth").hidden = false;
  $("login-form").reset();
  authMode(false);
  $("auth-error").textContent = message;
}

function accountInfo() {
  const peer = account.partner;
  $("lemon").disabled = $("pair").disabled = false;
  $("hint").textContent = `${account.name} · ${peer ? "已绑定 " + peer.name : "未绑定，可单独记录睡眠"}`;
  $("pair").textContent = peer ? "管理绑定" : "绑定伙伴";
  $("lemon-hint").textContent = peer ? "查看对方月历和评论" : "绑定后查看对方月历";
  const legacy = account.legacy();
  $("import-old").hidden = !legacy || legacy.imported;
}

function chooseRole() {
  resetView();
  $("auth").hidden = true;
  $("welcome").hidden = false;
  accountInfo();
  synchronize();
}

function explain(error) {
  if (error instanceof TypeError || error.name === "TimeoutError") return "连接失败，请检查网络后重试。";
  return error.message;
}

function expired(active, error) {
  if (!active || active !== account) return true;
  if (error.status !== 401) return false;
  active.forget();
  showLogin("登录已失效，请重新登录。");
  return true;
}

$("register").onclick = () => authMode(!registering);
$("login-form").onsubmit = async event => {
  event.preventDefault();
  $("login").disabled = $("register").disabled = true;
  $("auth-error").textContent = "";
  try {
    if (registering && $("repeat").value !== $("password").value) throw new Error("两次输入的密码不一致。");
    account = await signIn($("username").value, $("password").value, registering);
    $("login-form").reset();
    chooseRole();
    if (!$("import-old").hidden) offerImport();
  } catch (error) {
    $("auth-error").textContent = explain(error);
  } finally {
    $("login").disabled = $("register").disabled = false;
  }
};

function enter(role) {
  if (!account) return;
  if (role === "lemon" && !account.partner) return sharing();
  resetView();
  const active = account;
  store = { role, data: () => active.data(role) };
  $("identity").textContent = role === "lemon" ? "小柠檬" : "小香菇";
  $("plan").hidden = $("switch").hidden = false;
  $("welcome").hidden = true;
  today = localDay();
  $("sync").classList.remove("error");
  $("sync").textContent = "正在同步…";
  select(localDay(-1));
}

function select(day) {
  const changed = selected.slice(0, 7) !== day.slice(0, 7);
  if (changed) account.clearRemote();
  selected = day > today ? today : day;
  draw();
  if (changed || !lastSync) synchronize();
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
  $("share").textContent = account.partner ? "管理绑定" : "绑定伙伴";
  $("comment").disabled = !author && !account.live;
  $("feedback").disabled = !author && !account.live;
  $("report").disabled = !author && !account.live;
  $("feedback").classList.toggle("active", !!reply?.like);
  $("feedback").querySelector("use").setAttribute("href", reply?.like ? "#heart" : "#bubble");
  const count = days.filter(d => feedback[d] || sharedNotes[d]).length;
  $("feedback").querySelector("span").textContent = author ? `双人互动${count ? "  " + count : ""}` : "点赞和评论";
}

function synchronize() {
  if (!account || document.hidden) return;
  if (syncTask) {
    syncAgain = true;
    return;
  }
  const active = account, view = store;
  const month = selected.slice(0, 7);
  const before = account.partner?.bond;
  const dirty = Object.keys(active.mine().pending).length > 0;
  if (dirty || !lastSync || $("sync").classList.contains("error")) {
    $("sync").textContent = dirty ? "已存本机 · 同步中" : "正在同步…";
  }
  lastSync = Date.now();
  const load = view ? active.month(month, view.role) : active.flush().then(() => active.status());
  syncTask = load.then(updated => {
    if (account !== active || store !== view || document.hidden || month !== selected.slice(0, 7)) return;
    if (view && !updated) return;
    if (before !== active.partner?.bond) {
      if (before || $("invite-code") || $("invitation") || $("inviter-name")) clearDialog();
      toast(active.partner ? `已与 ${active.partner.name} 绑定` : "双向绑定已解除，个人记录已保留。");
    }
    accountInfo();
    if (!view) return;
    $("sync").classList.remove("error");
    $("sync").textContent = view.role === "lemon" ? `查看 ${active.partner.name}` : "已同步 · 凌晨记前一晚";
    draw();
  }).catch(error => {
    if (expired(active, error) || store !== view || month !== selected.slice(0, 7)) return;
    active.clearRemote();
    if (error.status === 409) {
      active.partner = null;
      chooseRole();
      toast("绑定已变化，正在刷新。");
      return;
    }
    if (!view) {
      $("hint").textContent = `${active.name} · 暂时离线，仅可查看自己的本机记录`;
      $("lemon").disabled = $("pair").disabled = true;
      return;
    }
    if (view.role === "lemon" || $("messages")) clearDialog();
    $("sync").classList.add("error");
    $("sync").textContent = view.role === "lemon" ? "离线 · 暂不可见" : dirty ? "已存本机 · 待同步" : "同步失败 · 显示本机";
    draw();
  }).finally(() => {
    syncTask = null;
    if (syncAgain) {
      syncAgain = false;
      synchronize();
    }
  });
}

function commit(value, message, channel) {
  if (store?.role !== "mushroom") throw new Error("只能修改自己的记录。");
  try {
    account.save(selected, value, channel);
  } catch {
    throw new Error("未保存，请检查本机存储空间或浏览器权限。");
  }
  draw();
  toast(message);
  synchronize();
}

function dialog(title, html, action, submit) {
  $("dialog-title").textContent = title;
  $("content").innerHTML = html;
  $("warning").textContent = "";
  $("save").textContent = action;
  $("save").classList.remove("danger");
  $("save").disabled = false;
  $("save").hidden = !submit;
  $("cancel").textContent = submit ? "取消" : "关闭";
  $("form").onsubmit = async event => {
    event.preventDefault();
    if (!submit || $("save").disabled) return;
    const active = account, form = $("form").onsubmit;
    $("save").disabled = true;
    $("warning").textContent = "";
    try {
      if (await submit() !== false && form === $("form").onsubmit) modal.close();
    } catch (err) {
      if (!expired(active, err) && form === $("form").onsubmit) {
        $("warning").textContent = explain(err);
        if (err.status === 409) synchronize();
      }
    } finally {
      if (form === $("form").onsubmit) $("save").disabled = false;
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
      <p>${account.partner ? "对方可见，清空并保存即可移除。" : "绑定后，伙伴可查看这里的历史留言。"}</p>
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
  const bond = account.partner?.bond;
  const version = account.live?.versions[selected] || 0;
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
  supervisor ? "发送" : "", supervisor ? async () => {
    const text = $("message").value.trim();
    const comments = [...(store.data().feedback[selected]?.comments || [])];
    if (!text && like === !!current?.like) throw new Error("请写下评论或点个赞。");
    if (text) comments.push(text);
    if (new TextEncoder().encode(JSON.stringify(comments)).length > 1300) throw new Error("这晚的评论太长了，请精简一下。");
    await account.react(selected, like || comments.length ? { like, comments } : null, bond, version);
    toast(text ? "评论已发送" : like ? "已点赞" : "已取消点赞");
    synchronize();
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

const sharingNotice = `<p>绑定后可互看过去和今后的打卡、睡眠时间和共享留言，也能点赞、评论。你们各自的月历不会合并。私人备注仅在自己的原设备可见。</p>`;

function offerImport() {
  const record = account.legacy();
  if (!record) return;
  dialog("导入本机旧版记录", `
    <p>本机留有 ${record.days} 晚的旧版小香菇记录。请确认它们属于当前账号 <b id="import-name"></b>。</p>
    <p>导入本机已有的打卡和共享留言，账号已有的同项记录优先。私人备注仅保留在本机，不导入旧伙伴和互动。</p>
    <p>原始数据保留，旧链接不会获得新账号的访问权。请在旧版主设备上操作。</p>`, "确认导入", async () => {
    await account.importLegacy();
    accountInfo();
    toast("旧记录已导入，请进入自己的月历查看");
  });
  $("import-name").textContent = account.name;
  $("cancel").textContent = "稍后再说";
}

function issueInvite() {
  dialog("生成一次性邀请码", sharingNotice + `
    <p>邀请码 15 分钟有效，第一位确认的账号将成为你唯一的伙伴。请只发给本人，重新生成会让旧码失效。</p>`,
  "生成邀请码", async () => {
    const form = $("form").onsubmit;
    const code = await account.invite();
    if (!modal.open || form !== $("form").onsubmit) return false;
    dialog("请把邀请码私发给伙伴", `
      <p>对方登录自己的账号，在「绑定伙伴」中粘贴邀请码。请勿公开此码。</p>
      <input id="invite-code" readonly aria-label="一次性邀请码">
      <p>15 分钟内有效，仅限一个账号使用。配对成功后双方均可切换角色。</p>
      <button type="button" class="text" id="revoke">作废邀请码</button>`,
    "复制邀请码", () => copyText($("invite-code"), "已复制邀请码"));
    $("invite-code").value = code;
    $("revoke").onclick = cancelInvite;
    return false;
  });
}

async function cancelInvite() {
  try {
    await account.api({ op: "cancel" });
    clearDialog();
    toast("邀请码已作废");
  } catch (error) { $("warning").textContent = explain(error); }
}

function confirmUnlink(peer) {
  dialog("解除绑定后无法恢复", `
    <p>将与 <b id="unlink-name"></b> 解除双向绑定，双方将立即失去对方月历的访问权限。</p>
    <p class="destructive">这段关系中的所有点赞和评论将永久删除。重新绑定也不会恢复。</p>
    <p>双方各自保留自己的睡眠记录、私人备注和自己写的共享留言。已保存到应用外的内容无法追回。</p>
    <label>输入「解除绑定」确认<input id="unlink-text" autocomplete="off" placeholder="解除绑定"></label>`,
  "确定解除", async () => {
    if ($("unlink-text").value !== "解除绑定") throw new Error("请输入完整的「解除绑定」。");
    await account.unlink(peer.bond, $("unlink-text").value);
    chooseRole();
    toast("已解除绑定，自己的月历已保留。");
  });
  $("unlink-name").textContent = peer.name;
  $("save").classList.add("danger");
  $("save").disabled = true;
  $("unlink-text").oninput = () => { $("save").disabled = $("unlink-text").value !== "解除绑定"; };
}

function sharing() {
  const peer = account.partner;
  if (peer) {
    dialog("管理绑定", `
      <p>你的伙伴：<b id="peer-name"></b></p>
      <p>小香菇记录自己的睡眠；小柠檬查看并评论对方的月历。换设备时登录同一个账号即可。</p>
      <div class="device-options"><button type="button" id="unlink" class="destructive">解除绑定</button></div>`,
    "立即同步", synchronize);
    $("peer-name").textContent = peer.name;
    $("unlink").onclick = () => confirmUnlink(peer);
    return;
  }
  dialog("绑定一位伙伴", sharingNotice + `
    <div class="device-options">
      <button type="button" id="generate">生成我的邀请码</button>
      <button type="button" id="revoke">作废旧码</button>
    </div>
    <label>已有对方的邀请码？<input id="invitation" autocomplete="off" spellcheck="false" placeholder="粘贴对方的 24 位邀请码"></label>`,
  "查看邀请人", async () => {
    const form = $("form").onsubmit;
    const code = $("invitation").value;
    const inviter = await account.preview(code);
    if (!modal.open || form !== $("form").onsubmit) return false;
    dialog("确认双向绑定", `<p>与 <b id="inviter-name"></b> 绑定，互相监督早睡？</p>` + sharingNotice,
      "确认绑定", async () => {
        await account.join(code, inviter.id);
        chooseRole();
        toast("绑定成功，选择小柠檬即可查看对方。");
      });
    $("inviter-name").textContent = inviter.name;
    return false;
  });
  $("generate").onclick = issueInvite;
  $("revoke").onclick = cancelInvite;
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
$("pair").onclick = sharing;
$("import-old").onclick = offerImport;
$("logout").onclick = () => {
  dialog("退出当前账号", "<p>只退出本机，不会解除绑定。未同步的记录将在下次登录同一账号后继续同步。</p>",
    "退出登录", async () => {
      try { await account.logout(); showLogin(); }
      catch { showLogin("已退出本机，服务端暂未确认注销。"); }
    });
};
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
  if (e.key === loginSlot || e.key === null) resume();
  else if (store && e.key === account.slot) draw();
});
window.addEventListener("online", synchronize);
function hidePartner() {
  if (!account) return;
  account.clearRemote();
  if (store?.role === "lemon" || $("messages") || $("unlink-text") || $("peer-name")) clearDialog();
  if (store) {
    draw();
    if (store.role === "lemon") $("sync").textContent = "重新联网后查看";
  }
  lastSync = 0;
}
window.addEventListener("offline", hidePartner);
window.addEventListener("pagehide", hidePartner);
function refresh() {
  if (!account || document.hidden) return;
  if (store && today !== localDay() && !modal.open) {
    today = localDay();
    draw();
  }
  if (Date.now() - lastSync > 15000) synchronize();
}
window.addEventListener("focus", refresh);
window.addEventListener("pageshow", refresh);
document.addEventListener("visibilitychange", () => document.hidden ? hidePartner() : refresh());
setInterval(refresh, 20000);
function resume() {
  resetView();
  try {
    account = Account.resume();
    if (!account) return showLogin();
    chooseRole();
    $("hint").textContent = `${account.name} · 正在确认绑定状态…`;
    $("lemon").disabled = $("pair").disabled = true;
  } catch { showLogin("无法读取本机登录信息。请检查存储权限。"); }
}
if (location.hash.startsWith("#join=")) {
  history.replaceState(null, "", location.pathname);
  window.addEventListener("load", () => toast("旧版邀请不能用于账号版，请使用新邀请码。"), { once: true });
}
resume();
