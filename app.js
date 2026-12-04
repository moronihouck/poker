/* =========================================================
   扑克战绩本 · 程序逻辑（Supabase 云端版）
   ---------------------------------------------------------
   目录：
     1. 连接 Supabase
     2. 登录 / 注册 / 退出
    2b. 读写数据库
     3. 小工具函数
    3b. 筛选（类型 / 级别 / 地点）
     4. 统计计算
     5. 显示：顶部统计卡
     6. 显示：累计盈利曲线
     7. 显示：现金局 / 锦标赛 分开统计
     8. 显示：按月统计表
     9. 显示：所有记录表
    10. 表单：添加 / 编辑 / 删除
    11. 导出 / 导入 / 上传旧记录
    12. 绑定按钮，启动页面

   每一场记录长这样：
   {
     id: 1,                 // 编号，数据库自动生成
     date: "2026-10-04",    // 日期
     type: "现金局",         // 现金局 或 锦标赛
     stakes: "1/2 NL",      // 级别，比如 1/2 NL、$100
     location: "Bay 101",   // 地点
     buyin: 200,            // 买入（美元）
     cashout: 340,          // 兑现（美元）
     hours: 4,              // 时长（小时）
     note: ""               // 备注
   }
   数据库里每一场还多两项：user_id（属于谁）、created_at（什么时候记的），
   这两项由数据库自动填，网页不用管。
   ========================================================= */


/* ---------- 1. 连接 Supabase ----------
   这两个值是公开的，可以写在网页里。
   真正保护数据的是数据库那边的"行级权限"（RLS）：每个人只能读写自己的记录。
   ⚠️ 千万不要把 service_role / secret key 写在这里。 */
const SUPABASE_URL = "https://bjonkmzzlkbwavyvltkb.supabase.co";
const SUPABASE_KEY = "sb_publishable_rNAXPupH-i1_HNU2AoIyPA_miHHh-Te";

// db 就是"连到数据库的那根线"，以后所有读写都通过它
// supabase 这个对象来自 index.html 里引入的 Supabase 工具库
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

let data = { sessions: [] };   // 当前登录用户的所有记录，从数据库读进来
let editingId = null;          // 正在编辑哪一场；null 表示在新增
let currentUser = null;        // 当前登录的用户；null 表示没登录
let screenShown = false;       // 页面是否已经按登录状态显示过一次


/* ---------- 2. 登录 / 注册 / 退出 ---------- */

// 在登录框下面显示一句提示
function setAuthMessage(text) {
  $("authMsg").textContent = text;
}

// 点"登录"（登录框是一个表单，按回车也会触发）
async function handleLogin(event) {
  event.preventDefault();
  setAuthMessage("登录中…");

  const { error } = await db.auth.signInWithPassword({
    email: $("email").value.trim(),
    password: $("password").value,
  });

  if (error) {
    setAuthMessage("登录失败：邮箱或密码不对，或者邮箱还没确认。");
    return;
  }
  setAuthMessage("");
  // 登录成功后，下面的 onAuthStateChange 会自动切换页面，这里不用管
}

// 点"注册新账号"
async function handleSignup() {
  const email = $("email").value.trim();
  const password = $("password").value;

  // 注册按钮不是提交按钮，浏览器不会帮我们检查，所以自己检查一下
  if (!email || password.length < 6) {
    setAuthMessage("请填好邮箱，密码至少 6 位。");
    return;
  }
  setAuthMessage("注册中…");

  const { data: result, error } = await db.auth.signUp({
    email: email,
    password: password,
    // 用户点了确认邮件里的链接后，回到现在这个网页
    options: { emailRedirectTo: location.origin + location.pathname },
  });

  if (error) {
    setAuthMessage("注册失败：" + error.message);
    return;
  }

  // 需要邮箱确认时，注册后不会马上登录（session 是 null）
  if (!result.session) {
    setAuthMessage("注册成功！请去邮箱点一下确认链接，然后回来登录。");
  }
}

// 点"退出"
async function handleLogout() {
  await db.auth.signOut();
}

// 根据有没有登录，决定显示登录框还是战绩本
async function showScreen() {
  screenShown = true;
  const loggedIn = currentUser !== null;

  $("authForm").hidden = loggedIn;       // 没登录：显示登录框
  $("userBar").hidden = !loggedIn;       // 登录了：显示邮箱和退出按钮
  $("topContent").hidden = !loggedIn;    // 登录了：显示筛选、统计、曲线
  $("app").hidden = !loggedIn;           // 登录了：显示下面所有区域

  if (loggedIn) {
    $("userEmail").textContent = currentUser.email;
    $("migrateBtn").hidden = !hasLocalData();
    resetForm();
    await loadData();
  } else {
    // 退出后清空，不留上一个人的数据
    data = { sessions: [] };
    showAll();                           // 用空数据重画，把页面上的旧内容也清掉
    $("userEmail").textContent = "";
    $("password").value = "";
    setMessage("");
  }
}

// Supabase 提供的"守门人"：登录状态一变就运行
// 刚打开页面、登录、退出时都会触发
db.auth.onAuthStateChange((event, session) => {
  const user = session ? session.user : null;
  const newId = user ? user.id : null;
  const oldId = currentUser ? currentUser.id : null;

  // 还是同一个人（比如定时刷新登录凭证），不用重新加载，免得打断正在填的表单
  if (screenShown && newId === oldId) return;

  currentUser = user;
  // Supabase 建议：不要在这个函数里直接 await 别的数据库操作，
  // 用 setTimeout 放到下一刻再做
  setTimeout(showScreen, 0);
});


/* ---------- 2b. 读写数据库 ---------- */

// 数据库里的一行 → 页面用的一场记录（金额、时长确保是数字）
function fromRow(r) {
  return {
    ...r,
    buyin: Number(r.buyin),
    cashout: Number(r.cashout),
    hours: Number(r.hours),
  };
}

// 任何来源的一场记录 → 要存进数据库的样子
// 只挑出需要的属性，去掉旧的 id（数据库会重新编号），缺的补上默认值
function toRow(s) {
  return {
    date: s.date,
    type: s.type,
    stakes: s.stakes || "",
    location: s.location || "",
    buyin: Number(s.buyin) || 0,
    cashout: Number(s.cashout) || 0,
    hours: Number(s.hours) || 0,
    note: s.note || "",
  };
}

// 从数据库读出当前用户的所有记录，然后重画整页
// 不用写"只查我的"：数据库的行级权限会自动过滤掉别人的记录
async function loadData() {
  const { data: rows, error } = await db
    .from("sessions")
    .select("*")
    .order("date")
    .order("id");

  if (error) {
    setMessage("读取失败：" + error.message);
    return;
  }

  data = { sessions: rows.map(fromRow) };
  showAll();
}

// 把一批记录上传到数据库（导入备份、上传旧记录都用它）
// 成功返回 true，失败返回 false
async function uploadSessions(list) {
  if (list.length === 0) {
    setMessage("没有可以上传的记录。");
    return false;
  }
  setMessage("上传中…");

  const { error } = await db.from("sessions").insert(list.map(toRow));
  if (error) {
    setMessage("上传失败：" + error.message);
    return false;
  }

  await loadData();
  setMessage(`已上传 ${list.length} 场记录 ✓`);
  return true;
}


/* ---------- 3. 小工具函数 ---------- */

// 根据 id 找到页面上的元素，比如 $("buyin")
function $(id) {
  return document.getElementById(id);
}

// 把数字变成钱的格式：1234 → "$1,234"，-56 → "-$56"
function money(n) {
  const sign = n < 0 ? "-" : "";
  const amount = Math.abs(Math.round(n)).toLocaleString("en-US");
  return sign + "$" + amount;
}

// 带正负号的钱：140 → "+$140"
function signedMoney(n) {
  return (n > 0 ? "+" : "") + money(n);
}

// 赢钱返回 "win"，输钱返回 "lose"，用来给文字上色
function colorClass(n) {
  return n >= 0 ? "win" : "lose";
}

// 一场的盈亏 = 兑现 - 买入
function profitOf(session) {
  return session.cashout - session.buyin;
}

// 防止备注里的 < > 等符号把页面弄乱
function safe(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 小时数 → "1h 10m" 这种好读的格式
function fmtHours(h) {
  const totalMinutes = Math.round(h * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return mm > 0 ? `${hh}h ${mm}m` : `${hh}h`;
}

// 今天的日期，格式 "2026-11-19"
function today() {
  return new Date().toLocaleDateString("en-CA");
}

// 在表单下方显示一句提示
function setMessage(text) {
  $("saveMsg").textContent = text;
}

// 按日期从早到晚排好序的记录（只包含符合筛选条件的）
function sortedSessions() {
  return filteredSessions().sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.id - b.id;
  });
}


/* ---------- 3b. 筛选 ----------
   页面顶部有三个下拉框：类型、级别、地点。
   所有统计都只算符合筛选条件的场次。 */

// 现在选的筛选条件；"" 表示 "全部"
function currentFilter() {
  return {
    type: $("fType").value,
    stakes: $("fStakes").value,
    location: $("fLocation").value,
  };
}

// 返回符合筛选条件的记录
function filteredSessions() {
  const f = currentFilter();
  return data.sessions.filter((s) =>
    (f.type === "" || s.type === f.type) &&
    (f.stakes === "" || s.stakes === f.stakes) &&
    (f.location === "" || s.location === f.location)
  );
}

// 从所有记录里找出出现过的某一项，去掉重复，排好序
// 比如 uniqueValues("location") → ["Bay 101", "Lucky Chances"]
function uniqueValues(field) {
  const values = data.sessions.map((s) => s[field]).filter((v) => v !== "");
  return [...new Set(values)].sort();
}

// 把选项放进下拉框，并尽量保留原来选中的那一项
function fillSelect(selectId, values) {
  const select = $(selectId);
  const before = select.value;
  const options = values.map((v) => `<option>${safe(v)}</option>`).join("");
  select.innerHTML = `<option value="">全部</option>` + options;
  select.value = values.includes(before) ? before : "";
}

// 把选项放进输入框的"提示列表"，填表时可以直接选，避免同一个地点写成两种名字
function fillSuggestions(listId, values) {
  $(listId).innerHTML = values.map((v) => `<option value="${safe(v)}">`).join("");
}

// 记录变化后，更新筛选下拉框和填表提示
function updateFilterOptions() {
  fillSelect("fStakes", uniqueValues("stakes"));
  fillSelect("fLocation", uniqueValues("location"));
  fillSuggestions("stakesList", uniqueValues("stakes"));
  fillSuggestions("locationList", uniqueValues("location"));
}

// 显示 "正在看：现金局 · 1/2 NL，共 3 场"
function showFilterSummary() {
  const f = currentFilter();
  const parts = [f.type, f.stakes, f.location].filter((v) => v !== "");
  const count = filteredSessions().length;
  if (parts.length === 0) {
    $("filterSummary").textContent = `全部记录，共 ${count} 场`;
    $("clearFilter").hidden = true;
  } else {
    $("filterSummary").textContent = `正在看：${parts.join(" · ")}，共 ${count} 场`;
    $("clearFilter").hidden = false;
  }
}

// 点 "清除筛选"
function clearFilter() {
  $("fType").value = "";
  $("fStakes").value = "";
  $("fLocation").value = "";
  showAll();
}


/* ---------- 4. 统计计算 ----------
   传入一组记录，算出各种统计数字。
   顶部、分类、月度统计都用这同一个函数。 */
function calcStats(list) {
  let profit = 0;      // 总盈利
  let hours = 0;       // 总时长
  let buyins = 0;      // 总买入
  let wins = 0;        // 赢钱的场数
  let best = 0;        // 单场最多赢
  let worst = 0;       // 单场最多输

  for (const s of list) {
    const p = profitOf(s);
    profit += p;
    hours += s.hours;
    buyins += s.buyin;
    if (p > 0) wins++;
    if (p > best) best = p;
    if (p < worst) worst = p;
  }

  return {
    count: list.length,
    profit: profit,
    hours: hours,
    best: best,
    worst: worst,
    // 时薪 = 总盈利 ÷ 总时长
    hourly: hours > 0 ? profit / hours : 0,
    // 赢钱场次占比（%）
    winRate: list.length > 0 ? (wins / list.length) * 100 : 0,
    // ROI（%）= 总盈利 ÷ 总买入，锦标赛常用
    roi: buyins > 0 ? (profit / buyins) * 100 : 0,
  };
}


/* ---------- 5. 显示：顶部统计卡 ---------- */

// 生成一张统计卡的 HTML
function statCard(value, label, isNegative, isBig) {
  const bigClass = isBig ? " big" : "";
  const negClass = isNegative ? " neg" : "";
  return `
    <div class="stat${bigClass}">
      <b class="num${negClass}">${value}</b>
      <span>${label}</span>
    </div>`;
}

function showTopStats() {
  const st = calcStats(filteredSessions());

  $("stats").innerHTML =
    statCard(money(st.profit), "总盈利", st.profit < 0, true) +
    statCard(money(st.hourly) + "/h", "时薪", st.hourly < 0) +
    statCard(fmtHours(st.hours), "总时长") +
    statCard(st.count, "场次") +
    statCard(Math.round(st.winRate) + "%", "赢钱场次占比") +
    statCard(money(st.best), "单场最多赢") +
    statCard(money(st.worst), "单场最多输");
}


/* ---------- 6. 显示：累计盈利曲线 ----------
   每打完一场，把总盈利记一个点，连成一条线。 */
function drawChart() {
  const svg = $("chart");
  const W = svg.clientWidth;     // 图的宽度（像素）
  const H = svg.clientHeight;    // 图的高度（像素）
  const list = sortedSessions();

  if (list.length === 0 || W === 0) {
    svg.innerHTML = "";
    return;
  }

  // 算出每场之后的累计盈利，最前面加一个 0 作为起点
  const points = [0];
  let total = 0;
  for (const s of list) {
    total += profitOf(s);
    points.push(total);
  }

  const max = Math.max(...points, 0);
  const min = Math.min(...points, 0);
  const last = points[points.length - 1];

  // 四周留白：左边放金额，右边放最后的数字
  const padLeft = 56, padRight = 70, padTop = 24, padBottom = 30;

  // 把"第几场"换算成横坐标，把"金额"换算成纵坐标
  function x(i) {
    return padLeft + (i / (points.length - 1 || 1)) * (W - padLeft - padRight);
  }
  function y(value) {
    return padTop + ((max - value) / (max - min || 1)) * (H - padTop - padBottom);
  }

  // 线上每个点的坐标，格式 "x,y x,y ..."
  const linePoints = points.map((v, i) => x(i) + "," + y(v)).join(" ");
  // 线下面的填色区域：从 0 线出发，沿着曲线，再回到 0 线
  const areaPoints = `${x(0)},${y(0)} ${linePoints} ${x(points.length - 1)},${y(0)}`;
  // 每一场的小圆点（第 0 个是起点，不画）
  const dots = points
    .slice(1)
    .map((v, i) => `<circle cx="${x(i + 1)}" cy="${y(v)}" r="4" fill="#f2c14e"/>`)
    .join("");

  const labelColor = "#cfe3d7";

  svg.innerHTML = `
    <!-- 标题 -->
    <text x="${padLeft}" y="16" fill="${labelColor}" font-size="13">累计盈利</text>

    <!-- $0 虚线 -->
    <line x1="${padLeft}" x2="${W - padRight}" y1="${y(0)}" y2="${y(0)}"
          stroke="rgba(255,255,255,.35)" stroke-dasharray="4 4"/>

    <!-- 左边的金额刻度：最高、0、最低 -->
    <text x="${padLeft - 8}" y="${y(0) + 4}"   fill="${labelColor}" font-size="13" text-anchor="end">$0</text>
    <text x="${padLeft - 8}" y="${y(max) + 4}" fill="${labelColor}" font-size="13" text-anchor="end">${max > 0 ? money(max) : ""}</text>
    <text x="${padLeft - 8}" y="${y(min) + 4}" fill="${labelColor}" font-size="13" text-anchor="end">${min < 0 ? money(min) : ""}</text>

    <!-- 填色区域、曲线、圆点 -->
    <polygon points="${areaPoints}" fill="rgba(242,193,78,.18)"/>
    <polyline points="${linePoints}" fill="none" stroke="#f2c14e" stroke-width="3" stroke-linejoin="round"/>
    ${dots}

    <!-- 曲线末端显示当前总盈利 -->
    <text x="${x(points.length - 1) + 8}" y="${y(last) + 5}" fill="#fff" font-size="15" font-weight="800">${money(last)}</text>

    <!-- 底部：第一场和最后一场的日期 -->
    <text x="${padLeft}" y="${H - 8}" fill="${labelColor}" font-size="13">${list[0].date}</text>
    <text x="${W - padRight}" y="${H - 8}" fill="${labelColor}" font-size="13" text-anchor="end">${list[list.length - 1].date}</text>
  `;
}


/* ---------- 7. 显示：现金局 / 锦标赛 分开统计 ---------- */

// 生成一个小数字块
function figure(value, label, cssClass, isMain) {
  const mainClass = isMain ? ' class="main"' : "";
  return `
    <div${mainClass}>
      <b class="num ${cssClass || ""}">${value}</b>
      <span>${label}</span>
    </div>`;
}

// 生成一种类型（现金局或锦标赛）的统计卡片
function kindCard(kind) {
  const list = filteredSessions().filter((s) => s.type === kind);
  const st = calcStats(list);

  // 两种类型都有的数字
  let figures =
    figure(money(st.profit), "总盈利", colorClass(st.profit), true) +
    figure(money(st.hourly) + "/h", "时薪", colorClass(st.hourly), true) +
    figure(fmtHours(st.hours), "总时长");

  // 各自特有的数字
  if (kind === "锦标赛") {
    figures +=
      figure(Math.round(st.roi) + "%", "ROI（投资回报率）", colorClass(st.roi)) +
      figure(Math.round(st.winRate) + "%", "进钱圈比例");
  } else {
    figures +=
      figure(Math.round(st.winRate) + "%", "赢钱场次占比") +
      figure(money(st.best), "单场最多赢");
  }

  return `
    <div class="panel kind">
      <h2>${kind}<span class="tag">${st.count} 场</span></h2>
      <div class="figs">${figures}</div>
    </div>`;
}

function showSplitStats() {
  $("split").innerHTML = kindCard("现金局") + kindCard("锦标赛");
}


/* ---------- 8. 显示：按月统计表 ---------- */

// 把记录按月份分组，结果像 { "2026-10": [...], "2026-11": [...] }
function groupByMonth(list) {
  const groups = {};
  for (const s of list) {
    const month = s.date.slice(0, 7);   // "2026-11-08" 取前 7 位 → "2026-11"
    if (!groups[month]) {
      groups[month] = [];
    }
    groups[month].push(s);
  }
  return groups;
}

// 某一类在这个月的盈亏；没打过就显示 "—"
function kindProfitCell(list, kind) {
  const ofKind = list.filter((s) => s.type === kind);
  if (ofKind.length === 0) {
    return "—";
  }
  const p = calcStats(ofKind).profit;
  return `<span class="${colorClass(p)}">${signedMoney(p)}</span>`;
}

function monthRow(month, list) {
  const st = calcStats(list);
  const [year, mon] = month.split("-");
  return `
    <tr>
      <td data-l="月份"><b>${year} 年 ${Number(mon)} 月</b></td>
      <td data-l="场次" class="r num">${st.count}</td>
      <td data-l="时长" class="r num">${fmtHours(st.hours)}</td>
      <td data-l="现金局" class="r num">${kindProfitCell(list, "现金局")}</td>
      <td data-l="锦标赛" class="r num">${kindProfitCell(list, "锦标赛")}</td>
      <td data-l="合计盈亏" class="r num ${colorClass(st.profit)}">${signedMoney(st.profit)}</td>
      <td data-l="时薪" class="r num ${colorClass(st.hourly)}">${signedMoney(st.hourly)}/h</td>
    </tr>`;
}

function showMonthStats() {
  const groups = groupByMonth(filteredSessions());
  const months = Object.keys(groups).sort().reverse();   // 最近的月份在上面

  if (months.length === 0) {
    $("months").innerHTML = `<tr><td colspan="7" class="empty">没有符合条件的记录</td></tr>`;
    return;
  }

  $("months").innerHTML = months.map((m) => monthRow(m, groups[m])).join("");
}


/* ---------- 9. 显示：所有记录表 ---------- */

function sessionRow(s) {
  const p = profitOf(s);
  const hourly = s.hours > 0 ? p / s.hours : 0;
  const color = colorClass(p);
  const note = s.note ? `<div class="note">${safe(s.note)}</div>` : "";

  return `
    <tr>
      <td data-l="日期"><span class="num">${s.date}</span>${note}</td>
      <td data-l="类型"><span class="tag">${safe(s.type)}</span></td>
      <td data-l="级别" class="nowrap">${safe(s.stakes)}</td>
      <td data-l="地点">${safe(s.location)}</td>
      <td data-l="买入" class="r num">${money(s.buyin)}</td>
      <td data-l="兑现" class="r num">${money(s.cashout)}</td>
      <td data-l="盈亏" class="r num ${color}">${signedMoney(p)}</td>
      <td data-l="时长" class="r num">${fmtHours(s.hours)}</td>
      <td data-l="时薪" class="r num ${color}">${money(hourly)}/h</td>
      <td data-l="" class="act">
        <button data-edit="${s.id}">编辑</button>
        <button data-del="${s.id}">删除</button>
      </td>
    </tr>`;
}

function showSessionList() {
  const rows = sortedSessions().reverse();   // 最新的在上面

  if (rows.length === 0) {
    const text = data.sessions.length === 0
      ? "还没有记录，从左边添加第一场吧"
      : "没有符合筛选条件的记录";
    $("list").innerHTML = `<tr><td colspan="10" class="empty">${text}</td></tr>`;
    return;
  }

  $("list").innerHTML = rows.map(sessionRow).join("");
}




// 把所有区域都重新显示一遍（数据有变化时调用）
function showAll() {
  updateFilterOptions();
  showFilterSummary();
  showTopStats();
  drawChart();
  showSplitStats();
  showMonthStats();
  showSessionList();
}


/* ---------- 10. 表单：添加 / 编辑 / 删除 ---------- */

const FORM_FIELDS = ["date", "type", "stakes", "location", "buyin", "cashout", "note"];

// 读出表单里填的内容
function readForm() {
  return {
    date: $("date").value,
    type: $("type").value,
    stakes: $("stakes").value.trim(),
    location: $("location").value.trim(),
    buyin: Number($("buyin").value) || 0,
    cashout: Number($("cashout").value) || 0,
    // 小时 + 分钟 ÷ 60，比如 1 小时 10 分 → 1 + 10/60 = 1.1667
    hours: (Number($("hoursH").value) || 0) + (Number($("hoursM").value) || 0) / 60,
    note: $("note").value.trim(),
  };
}

// 一边填数字，一边在下面显示 "这一场：+$140，时薪 $35/h"
function updatePreview() {
  if (!$("buyin").value && !$("cashout").value) {
    $("preview").textContent = "";
    return;
  }
  const f = readForm();
  const p = f.cashout - f.buyin;
  let text = `这一场：<span class="num ${colorClass(p)}">${signedMoney(p)}</span>`;
  if (f.hours > 0) {
    text += `，时薪 ${money(p / f.hours)}/h`;
  }
  $("preview").innerHTML = text;
}

// 清空表单，回到 "添加一场" 状态
function resetForm() {
  $("form").reset();
  $("date").value = today();
  editingId = null;
  $("formTitle").textContent = "添加一场";
  $("submitBtn").textContent = "保存这一场";
  $("cancelBtn").hidden = true;
  updatePreview();
}

// 把某一场的内容填进表单，进入 "编辑" 状态
function startEditing(id) {
  const s = data.sessions.find((x) => x.id === id);
  for (const field of FORM_FIELDS) {
    $(field).value = s[field];
  }
  // 时长：把小时数拆成"小时"和"分钟"两个框
  const totalMinutes = Math.round(s.hours * 60);     // 1.1667 小时 → 70 分钟
  $("hoursH").value = Math.floor(totalMinutes / 60); // 70 ÷ 60 = 1.16… → 往下取整 → 1
  $("hoursM").value = totalMinutes % 60;             // 70 除以 60 的余数 → 10

  editingId = id;
  $("formTitle").textContent = "编辑这一场";
  $("submitBtn").textContent = "保存修改";
  $("cancelBtn").hidden = false;
  updatePreview();
  $("form").scrollIntoView({ behavior: "smooth" });
}

// 点 "保存这一场" / "保存修改"
async function handleSubmit(event) {
  event.preventDefault();      // 不让浏览器刷新页面
  const f = readForm();

  // 保存期间先把按钮禁用，免得网慢时连点两次存了两场
  $("submitBtn").disabled = true;
  setMessage("保存中…");

  let result;
  if (editingId) {
    // 编辑：更新 id 等于 editingId 的那一行
    result = await db.from("sessions").update(f).eq("id", editingId);
  } else {
    // 新增：插入一行，id 由数据库自动生成
    result = await db.from("sessions").insert(f);
  }

  $("submitBtn").disabled = false;

  if (result.error) {
    // 保存失败时，表单内容保留，方便重试
    setMessage("保存失败：" + result.error.message);
    return;
  }

  resetForm();
  await loadData();            // 重新从数据库读一遍，保证页面和数据库一致
  setMessage("已保存到云端 ✓");
}

// 表格里点 "编辑" 或 "删除"
async function handleListClick(event) {
  const button = event.target;
  const editId = Number(button.dataset.edit);
  const delId = Number(button.dataset.del);

  if (editId) {
    startEditing(editId);
  }

  if (delId) {
    // 第一次点只是变成 "确认删除？"，再点一次才真的删，防止手滑
    if (button.textContent !== "确认删除？") {
      button.textContent = "确认删除？";
      return;
    }
    button.disabled = true;
    const { error } = await db.from("sessions").delete().eq("id", delId);
    if (error) {
      setMessage("删除失败：" + error.message);
      button.disabled = false;
      return;
    }
    // 如果删的正好是正在编辑的那一场，表单也要清掉
    if (editingId === delId) resetForm();
    await loadData();
    setMessage("已删除 ✓");
  }
}


/* ---------- 11. 导出 / 导入 / 上传旧记录 ---------- */

// 导出：把所有记录下载成一个 .json 文件
function exportBackup() {
  const text = JSON.stringify(data, null, 2);
  const blob = new Blob([text], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "poker-backup-" + today() + ".json";
  link.click();
}

// 导入：读取一个备份文件，把里面的记录"追加"到云端
// 注意是追加，不是替换：同一个文件导入两次，记录会重复
async function importBackup(event) {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const loaded = JSON.parse(await file.text());
    if (!Array.isArray(loaded.sessions)) {
      throw new Error("格式不对");
    }
    if (loaded.sample) {
      setMessage("这个文件里是示例数据，不用导入。");
    } else {
      await uploadSessions(loaded.sessions);
    }
  } catch (err) {
    setMessage("这个文件读不了，请选之前导出的备份文件。");
  }

  event.target.value = "";   // 清空，方便下次再选同一个文件
}

// 以前版本存在这个浏览器 localStorage 里的记录
const OLD_STORE_KEY = "poker-sessions";
const MIGRATED_KEY = "poker-migrated";   // 上传过就记一下，免得重复上传

function localSessions() {
  try {
    const old = JSON.parse(localStorage.getItem(OLD_STORE_KEY));
    if (old && !old.sample && Array.isArray(old.sessions)) {
      return old.sessions;
    }
  } catch (err) {
    // 读不到就当没有
  }
  return [];
}

// 这个浏览器里有没有还没上传的旧记录
function hasLocalData() {
  try {
    if (localStorage.getItem(MIGRATED_KEY) === "yes") return false;
  } catch (err) {
    return false;
  }
  return localSessions().length > 0;
}

// 点 "上传这个浏览器里的旧记录"
async function migrateLocal() {
  $("migrateBtn").disabled = true;
  const ok = await uploadSessions(localSessions());
  $("migrateBtn").disabled = false;
  if (ok) {
    try {
      localStorage.setItem(MIGRATED_KEY, "yes");
    } catch (err) {}
    $("migrateBtn").hidden = true;
  }
}


/* ---------- 12. 绑定按钮，启动页面 ---------- */

// 登录区
$("authForm").addEventListener("submit", handleLogin);
$("signupBtn").addEventListener("click", handleSignup);
$("logoutBtn").addEventListener("click", handleLogout);

// 表单和记录
$("form").addEventListener("submit", handleSubmit);
$("cancelBtn").addEventListener("click", resetForm);
$("list").addEventListener("click", handleListClick);

// 筛选下拉框一改，整页重新统计
$("fType").addEventListener("change", showAll);
$("fStakes").addEventListener("change", showAll);
$("fLocation").addEventListener("change", showAll);
$("clearFilter").addEventListener("click", clearFilter);

// 备份
$("exportBtn").addEventListener("click", exportBackup);
$("importFile").addEventListener("change", importBackup);
$("migrateBtn").addEventListener("click", migrateLocal);

// 买入、兑现、时长 一改动就更新预览
$("buyin").addEventListener("input", updatePreview);
$("cashout").addEventListener("input", updatePreview);
$("hoursH").addEventListener("input", updatePreview);
$("hoursM").addEventListener("input", updatePreview);

// 窗口大小变化时重画曲线
const chartWatcher = new ResizeObserver(drawChart);
chartWatcher.observe($("chart"));

// 启动：先准备好表单
// 显示登录框还是战绩本，由上面的 onAuthStateChange 决定
resetForm();
