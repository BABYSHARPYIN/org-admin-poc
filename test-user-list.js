const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const htmlPath = path.join(__dirname, "index.html");
const html = fs.readFileSync(htmlPath, "utf8");

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

const userTable = html.match(/<table class="data user-table">[\s\S]*?<tbody id="user-tbody">/);
check(userTable, "user list table markup should be present");
if (userTable) {
  check(
    userTable[0].includes("<th>组织信息</th>"),
    "user table should have an 组织信息 column"
  );
  check(
    /<th>姓名<\/th>[\s\S]*<th>账号<\/th>[\s\S]*<th>邮箱<\/th>[\s\S]*<th>手机号<\/th>[\s\S]*<th>组织信息<\/th>[\s\S]*<th>兼岗信息<\/th>[\s\S]*<th>账号类型<\/th>[\s\S]*<th class="action-col">操作<\/th>/.test(userTable[0]),
    "user columns should be 姓名 / 账号 / 邮箱 / 手机号 / 组织信息 / 兼岗信息 / 账号类型 / 操作"
  );
}

check(!html.includes("功能角色"), "the POC should not show the invented term 功能角色");
check(!html.includes("用户详情"), "an existing user drawer should be titled 用户信息, not 用户详情");
check(html.includes('placeholder="请输入邮箱地址"'), "邮箱 placeholder should match production: 请输入邮箱地址");
check(html.includes('placeholder="请输入手机号"'), "手机号 placeholder should match production: 请输入手机号");
check(html.includes(">账号类型<") || html.includes(">账号类型<span"), "user drawer should label the account type 账号类型");
check(/<select[^>]*id="uf-account-type"/.test(html), "账号类型 should be a single-select control");
check(
  /textContent = isEdit \? "用户信息" : "新增用户"/.test(html),
  "edit drawer title should be 用户信息 and create should stay 新增用户"
);
check(!html.includes("（预置）"), "账号类型 options should use the role names without a （预置） suffix");
const kbTable = html.match(/<table class="data">[\s\S]*?<tbody id="kb-member-tbody">/);
check(kbTable && kbTable[0].includes("<th>角色</th>"), "knowledge-base auth table should keep the resource column 角色");

check(!html.includes("当前组织"), "user list should not show the 当前组织 breadcrumb");
check(!html.includes("清除选择"), "user list should not show 清除选择");
check(!html.includes("全部用户"), "org tree should not include a synthetic 全部用户 node");
check(!html.includes("tree-badge"), "org tree should not render member counts");
check(html.includes('id="org-filter"'), "organization tree should be a filter control on the user list");
check(!html.includes('class="org-pane"'), "user list should not keep a side organization pane");
check(!html.includes("主要岗位") && !html.includes("兼职岗") && !html.includes("主副岗"), "user info should not show 主要岗位, 兼职岗, or 主副岗");
check(html.includes('id="org-filter-include-children"') && html.includes("包含下级节点"), "org filter should include a child-node switch, off unless the user turns it on");
check(html.includes('id="org-filter-cancel">取消<') && html.includes('id="org-filter-confirm">确认<'), "org filter actions should be labeled exactly 取消 and 确认");
check(!html.includes("不包含下级"), "the fixed no-descendant hint should not override the child-node switch");
check(html.includes("组织同步记录"), "sync entry should be labeled 组织同步记录");
check(!html.includes(">同步记录<") && !html.includes(">同步记录<span"), "the old 同步记录 label should not remain");
check(!html.includes('id="filter-hint"'), "org filter chip markup should be removed");
check(!html.includes('id="clear-filter"'), "clear-selection control should be removed");
const searchFn = html.match(/function currentUserResults\(\) \{[\s\S]*?return list;\s*\}/);
check(
  !!(searchFn && searchFn[0].includes("customerInfo")),
  "user search should match serialized customer user-info (customerInfo)"
);

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => resolve(data));
    }).on("error", reject);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withPage(run) {
  if (process.env.POC_TEST_DOM === "jsdom") {
    const { JSDOM } = require("jsdom");
    const dom = new JSDOM(html, {
      runScripts: "dangerously",
      pretendToBeVisual: true,
      url: "https://poc.test/",
      beforeParse(window) {
        window.__orgSyncDelayMs = 20;
        Object.defineProperty(window.HTMLElement.prototype, "innerText", {
          get() { return this.textContent; },
        });
      },
    });
    try {
      await run(async (expression) => dom.window.eval(expression));
    } finally {
      dom.window.close();
    }
    return;
  }
  const port = 9333;
  const userData = fs.mkdtempSync("/tmp/chrome-user-list-");
  const chrome = spawn(
    process.env.CHROME_PATH || "/usr/bin/google-chrome",
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-first-run",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userData}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    let version;
    for (let i = 0; i < 50; i += 1) {
      try {
        version = JSON.parse(await get(`http://127.0.0.1:${port}/json/version`));
        break;
      } catch (error) {
        await sleep(100);
      }
    }
    if (!version) throw new Error("Chrome did not expose a debugging port");

    const pages = JSON.parse(await get(`http://127.0.0.1:${port}/json/list`));
    const page = pages.find((item) => item.type === "page");
    if (!page) throw new Error("Chrome did not open a page target");

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });

    let nextId = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      }
    });

    function send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evaluate(expression) {
      const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        const text = result.exceptionDetails.text || "evaluation failed";
        const desc = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
        throw new Error(desc || text);
      }
      return result.result.value;
    }

    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__orgSyncDelayMs = 20;" });
    await send("Page.navigate", { url: "file://" + htmlPath });
    for (let i = 0; i < 50; i += 1) {
      const ready = await evaluate("document.querySelectorAll('#user-tbody tr').length > 0");
      if (ready) break;
      await sleep(100);
      if (i === 49) throw new Error("user table did not render");
    }

    await run(evaluate);
    ws.close();
  } finally {
    chrome.kill("SIGKILL");
  }
}

async function main() {
  if (failures.length) {
    console.error(failures.map((message) => "- " + message).join("\n"));
    process.exit(1);
  }

  await withPage(async (evaluate) => {
    const snapshot = await evaluate(`(() => {
      const text = document.body.innerText;
      const headers = Array.from(document.querySelectorAll("#page-org-users thead th")).map((th) => th.textContent.trim());
      const rows = Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) =>
        Array.from(tr.children).map((td) => td.textContent.trim())
      );
      return {
        headers,
        rows,
        showsCurrentOrg: text.includes("当前组织"),
        showsClear: text.includes("清除选择"),
        total: document.getElementById("user-pagination-label").textContent,
        treeLabels: Array.from(document.querySelectorAll("#org-tree .tree-label")).map((el) => el.textContent.trim()),
        activeRows: document.querySelectorAll("#org-tree .tree-row.active").length,
        toast: (document.querySelector("#toast-wrap .toast") || {}).textContent || "",
      };
    })()`);
    check(snapshot.toast !== "工号错误", "load/refresh 查不到 should not toast 工号错误, got " + snapshot.toast);

    check(
      snapshot.headers.join(" / ") === "姓名 / 账号 / 邮箱 / 手机号 / 组织信息 / 兼岗信息 / 账号类型 / 操作",
      "rendered headers should be 姓名 / 账号 / 邮箱 / 手机号 / 组织信息 / 兼岗信息 / 账号类型 / 操作, got " + snapshot.headers.join(" / ")
    );
    check(!snapshot.treeLabels.includes("全部用户"), "rendered org tree should not contain 全部用户, got " + snapshot.treeLabels.join(", "));
    check(snapshot.treeLabels[0] === "星河科技集团", "tree should start at the company root, got " + snapshot.treeLabels[0]);
    check(snapshot.activeRows === 0, "no org node should be selected on load");
    check(snapshot.total.includes("共 12 人"), "no selection should list every user, got " + snapshot.total);
    check(!snapshot.showsCurrentOrg, "rendered user list should not include 当前组织");
    check(!snapshot.showsClear, "rendered user list should not include 清除选择");

    const wang = snapshot.rows.find((row) => row[1] === "wangqiang");
    check(!!wang, "王强 should be on the first page");
    if (wang) {
      check(
        wang[4] === "星河科技集团 / 星河智造子公司 / 生产部 / 生产1部 / 操作工",
        "王强 组织信息 should be the full org path, got " + wang[4]
      );
      check(wang[5] === "-", "王强 has no part-time post, 兼岗信息 should be -, got " + wang[5]);
    }
    const zhang = snapshot.rows.find((row) => row[1] === "zhangwei");
    check(!!zhang, "张伟 should be on the first page");
    if (zhang) {
      check(
        zhang[5] === "销售部 / 销售经理、人力资源部 / HRBP",
        "张伟 兼岗信息 should be plain joined text, got " + zhang[5]
      );
    }
    const liu = snapshot.rows.find((row) => row[1] === "liuyang");
    check(!!liu, "刘洋 should be on the first page");
    if (liu) {
      check(liu[4] === "-", "users without an organization should show - in 组织信息, got " + liu[4]);
      check(liu[5] === "-", "users without an organization should show - in 兼岗信息, got " + liu[5]);
      check(!liu[4].includes("星河"), "no-organization users should not show the root org name");
    }

    const byJob = await evaluate(`(() => {
      const input = document.getElementById("user-search");
      input.value = "生产主管";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const rows = Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim());
      return { rows, total: document.getElementById("user-pagination-label").textContent };
    })()`);
    check(
      byJob.rows.length === 1 && byJob.rows[0] === "lina",
      "searching customer JSON value 生产主管 should match 李娜 only, got " + JSON.stringify(byJob)
    );

    const byKey = await evaluate(`(() => {
      const input = document.getElementById("user-search");
      input.value = "staffstatus";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const accounts = Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim());
      return { accounts, total: document.getElementById("user-pagination-label").textContent };
    })()`);
    const withCustomerInfo = ["zhangwei", "lina", "wangqiang", "zhaomin", "chenchen", "wulei", "zhengshuang", "yinyue"];
    check(
      byKey.total.includes("共 8 人") && withCustomerInfo.every((account) => byKey.accounts.includes(account)),
      "LIKE over serialized customer JSON should match staffStatus case-insensitively, got " + JSON.stringify(byKey)
    );

    const byName = await evaluate(`(() => {
      const input = document.getElementById("user-search");
      input.value = "wangqiang";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[0].textContent.trim());
    })()`);
    check(byName.length === 1 && byName[0] === "王强", "search should still match account, got " + JSON.stringify(byName));

    const filtered = await evaluate(`(() => {
      const input = document.getElementById("user-search");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const label = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === "操作工");
      label.closest(".tree-row").click();
      document.getElementById("org-filter-confirm").click();
      const text = document.body.innerText;
      const rows = Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) =>
        Array.from(tr.children).map((td) => td.textContent.trim())
      );
      return {
        rows,
        total: document.getElementById("user-pagination-label").textContent,
        showsCurrentOrg: text.includes("当前组织"),
        showsClear: text.includes("清除选择"),
      };
    })()`);
    check(
      filtered.rows.length === 1 && filtered.rows[0][1] === "wangqiang",
      "selecting 操作工 should still filter the user list, got " + JSON.stringify(filtered.rows)
    );
    check(!filtered.showsCurrentOrg && !filtered.showsClear, "selecting a node should not bring back 当前组织 or 清除选择");

    const cleared = await evaluate(`(() => {
      const label = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === "操作工");
      label.closest(".tree-row").click();
      document.getElementById("org-filter-confirm").click();
      return {
        active: document.querySelectorAll("#org-tree .tree-row.active").length,
        total: document.getElementById("user-pagination-label").textContent,
        names: Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[0].textContent.trim()),
      };
    })()`);
    check(cleared.active === 0, "clicking the selected node again should clear the selection");
    check(
      cleared.total.includes("共 12 人") && cleared.names.includes("张伟") && cleared.names.includes("王强"),
      "clearing the org selection should show all users, got " + JSON.stringify(cleared)
    );

    const narrowed = await evaluate(`(() => {
      const label = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === "研发部");
      label.closest(".tree-row").click();
      document.getElementById("org-filter-confirm").click();
      const input = document.getElementById("user-search");
      input.value = "产品经理";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim()).sort();
    })()`);
    check(
      narrowed.join(",") === "zhangwei",
      "checking only 研发部 should not cascade to child posts, got " + JSON.stringify(narrowed)
    );

    const multi = await evaluate(`(() => {
      const clickNode = (name) => {
        const label = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === name);
        label.closest(".tree-row").click();
      };
      const confirm = () => document.getElementById("org-filter-confirm").click();
      const accounts = () => Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim()).sort();
      clickNode("产品经理");
      confirm();
      const both = accounts();
      clickNode("研发部");
      clickNode("产品经理");
      const input = document.getElementById("user-search");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      clickNode("销售部");
      confirm();
      const partTime = accounts();
      clickNode("销售部");
      confirm();
      clickNode("星河数据子公司");
      const active = document.querySelectorAll("#org-tree .tree-row.active").length;
      confirm();
      const parentOnly = accounts();
      clickNode("星河数据子公司");
      confirm();
      return { both, partTime, parentOnly, active };
    })()`);
    check(
      multi.both.join(",") === "yinyue,zhangwei",
      "checking 研发部 and 产品经理 should union those nodes only, got " + JSON.stringify(multi.both)
    );
    check(
      multi.partTime.join(",") === "zhangwei",
      "part-time org 销售部 should find 张伟 without his primary node, got " + JSON.stringify(multi.partTime)
    );
    check(
      multi.parentOnly.join(",") === "" && multi.active === 1,
      "checking only the parent of a part-time org should not cascade, got " + JSON.stringify(multi)
    );

    const filterFlow = await evaluate(`(() => {
      const panel = () => document.getElementById("org-filter-panel");
      const toggle = () => document.getElementById("org-filter-toggle");
      const open = () => { if (panel().hidden) toggle().click(); };
      const clickNode = (name) => {
        open();
        const label = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === name);
        if (!label) throw new Error("missing node " + name);
        label.closest(".tree-row").click();
      };
      const accounts = () => Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim()).sort();
      const total = () => document.getElementById("user-pagination-label").textContent;
      const checked = () => Array.from(document.querySelectorAll("#org-tree .tree-check:checked")).map((box) => box.getAttribute("aria-label"));
      const input = document.getElementById("user-search");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelectorAll("#org-tree .tree-row.active").forEach((row) => row.click());
      document.getElementById("org-filter-confirm").click();

      open();
      const before = total();
      clickNode("生产1部");
      const whileOpen = {
        panelOpen: panel().hidden === false,
        expanded: toggle().getAttribute("aria-expanded"),
        total: total(),
        checked: checked().includes("选择生产1部"),
        label: toggle().textContent.trim(),
      };
      document.getElementById("org-filter-cancel").click();
      const cancelled = {
        panelOpen: panel().hidden === false,
        total: total(),
        label: toggle().textContent.trim(),
        active: document.querySelectorAll("#org-tree .tree-row.active").length,
      };
      open();
      const restored = !checked().includes("选择生产1部");
      clickNode("生产1部");
      document.getElementById("org-filter-confirm").click();
      const confirmed = {
        panelOpen: panel().hidden === false,
        label: toggle().textContent.trim(),
        accounts: accounts(),
      };

      open();
      const sw = document.getElementById("org-filter-include-children");
      sw.checked = true;
      sw.dispatchEvent(new Event("change", { bubbles: true }));
      clickNode("研发部");
      const pendingCascade = checked().includes("选择算法工程师");
      document.getElementById("org-filter-cancel").click();
      const cancelSwitch = {
        accounts: accounts(),
        label: toggle().textContent.trim(),
        switchOn: sw.checked,
        panelOpen: panel().hidden === false,
        pendingCascade,
      };

      open();
      sw.checked = true;
      sw.dispatchEvent(new Event("change", { bubbles: true }));
      const cascaded = checked();
      document.getElementById("org-filter-confirm").click();
      const withChildren = accounts();

      open();
      clickNode("操作工");
      const afterUncheck = {
        panelOpen: panel().hidden === false,
        opChecked: checked().includes("选择操作工"),
        parentChecked: checked().includes("选择生产1部"),
        siblingChecked: checked().includes("选择班长"),
        otherDept: checked().includes("选择生产2部"),
      };
      document.getElementById("org-filter-confirm").click();
      const withoutOp = accounts();

      open();
      sw.checked = false;
      sw.dispatchEvent(new Event("change", { bubbles: true }));
      Array.from(document.querySelectorAll("#org-tree .tree-row.active")).forEach((row) => row.click());
      document.getElementById("org-filter-confirm").click();
      return { before, whileOpen, cancelled, restored, confirmed, cancelSwitch, cascaded, withChildren, afterUncheck, withoutOp, cleared: total(), switchLeftOn: sw.checked };
    })()`);
    check(filterFlow.whileOpen.panelOpen && filterFlow.whileOpen.expanded === "true", "checking a node should keep the org filter panel open, got " + JSON.stringify(filterFlow.whileOpen));
    check(filterFlow.whileOpen.checked && filterFlow.whileOpen.total === filterFlow.before && filterFlow.whileOpen.label === "组织", "pending checks should not filter until confirm, got " + JSON.stringify(filterFlow.whileOpen));
    check(!filterFlow.cancelled.panelOpen && filterFlow.cancelled.total === filterFlow.before && filterFlow.cancelled.label === "组织" && filterFlow.cancelled.active === 0, "取消 should discard pending checks and close the panel, got " + JSON.stringify(filterFlow.cancelled));
    check(filterFlow.restored, "reopening after 取消 should restore the last applied selection");
    check(!filterFlow.confirmed.panelOpen && filterFlow.confirmed.label === "组织：生产1部" && filterFlow.confirmed.accounts.join(",") === "lina", "确认 should apply only the directly checked node and close, got " + JSON.stringify(filterFlow.confirmed));
    check(filterFlow.cancelSwitch.pendingCascade && !filterFlow.cancelSwitch.switchOn && !filterFlow.cancelSwitch.panelOpen && filterFlow.cancelSwitch.label === "组织：生产1部" && filterFlow.cancelSwitch.accounts.join(",") === "lina", "取消 should discard an in-progress child-node switch, got " + JSON.stringify(filterFlow.cancelSwitch));
    check(filterFlow.cascaded.includes("选择操作工") && filterFlow.cascaded.includes("选择质检员") && !filterFlow.cascaded.includes("选择生产2部"), "turning the child-node switch on should check descendants of the pending node, got " + JSON.stringify(filterFlow.cascaded));
    check(filterFlow.withChildren.join(",") === "lina,wangqiang", "child-node switch on should include descendant posts, got " + JSON.stringify(filterFlow.withChildren));
    check(filterFlow.afterUncheck.panelOpen && !filterFlow.afterUncheck.opChecked && filterFlow.afterUncheck.parentChecked && filterFlow.afterUncheck.siblingChecked && !filterFlow.afterUncheck.otherDept, "unchecking a descendant should stay consistent while the switch is on, got " + JSON.stringify(filterFlow.afterUncheck));
    check(filterFlow.withoutOp.join(",") === "lina", "unchecking 操作工 should drop only that post's users, got " + JSON.stringify(filterFlow.withoutOp));
    check(filterFlow.cleared.includes("共 12 人") && filterFlow.switchLeftOn === false, "clearing the filter should restore every user and leave the switch off, got " + JSON.stringify(filterFlow));

    const drawer = await evaluate(`(() => {
      document.querySelectorAll("#org-tree .tree-row.active").forEach((row) => row.click());
      document.getElementById("org-filter-confirm").click();
      const input = document.getElementById("user-search");
      input.value = "yinyue";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const row = Array.from(document.querySelectorAll("#user-tbody tr")).find((tr) => tr.children[1].textContent.trim() === "yinyue");
      const listOrg = row.children[4].textContent.trim();
      const listPart = row.children[5].textContent.trim();
      row.querySelector("[data-view]").click();
      const form = document.getElementById("user-form");
      const labels = Array.from(form.querySelectorAll(".form-row"))
        .filter((row) => row.style.display !== "none")
        .map((row) => row.querySelector("label").textContent.replace(/\\*/g, "").trim());
      const select = document.getElementById("uf-account-type");
      const options = Array.from(select.options).map((option) => option.textContent.trim());
      const drawerText = form.innerText;
      return {
        title: document.getElementById("user-modal-title").textContent.trim(),
        labels,
        emailPlaceholder: document.getElementById("uf-email").getAttribute("placeholder"),
        phonePlaceholder: document.getElementById("uf-phone").getAttribute("placeholder"),
        options,
        value: select.selectedOptions[0] ? select.selectedOptions[0].textContent.trim() : "",
        multiple: !!select.multiple,
        forbidden: document.documentElement.innerHTML.includes("功能角色"),
        employeeLabel: document.querySelector('label[for="uf-employee-no"]').textContent.trim(),
        customerFieldPresent: !!document.getElementById("uf-customer-info"),
        employeeReadonly: document.getElementById("uf-employee-no").readOnly,
        employeeDisabled: document.getElementById("uf-employee-no").disabled,
        ssoButtonPresent: !!document.getElementById("btn-sso-login"),
        listOrg,
        listPart,
        showsPosts: drawerText.includes("主要岗位") || drawerText.includes("兼职岗") || drawerText.includes("主副岗"),
        postNodes: !!document.getElementById("uf-primary-post") || !!document.getElementById("uf-part-time-posts"),
      };
    })()`);
    check(drawer.title === "用户信息", "opening 尹悦 should title the drawer 用户信息, got " + drawer.title);
    check(
      drawer.labels.join(" / ") === "姓名 / 账号 / 邮箱 / 手机号 / 账号类型 / SSO_ID",
      "edit drawer should keep the other user fields and omit posts, got " + drawer.labels.join(" / ")
    );
    check(!drawer.showsPosts && !drawer.postNodes, "user info should not show 主要岗位, 兼职岗, or 主副岗");
    check(drawer.listPart === "-", "尹悦 should show - in 兼岗信息, got " + drawer.listPart);
    check(drawer.listOrg.includes("研发部") && drawer.listOrg.includes("产品经理"), "尹悦 组织信息 should stay on the list, got " + drawer.listOrg);
    check(drawer.emailPlaceholder === "请输入邮箱地址", "邮箱 placeholder should be 请输入邮箱地址, got " + drawer.emailPlaceholder);
    check(drawer.phonePlaceholder === "请输入手机号", "手机号 placeholder should be 请输入手机号, got " + drawer.phonePlaceholder);
    check(!drawer.multiple, "账号类型 should be a single-select");
    check(
      drawer.options.join(" / ") === "管理员 / 子管理员 / 普通用户",
      "账号类型 options should be the existing demo roles, got " + drawer.options.join(" / ")
    );
    check(drawer.value === "普通用户", "尹悦 should open as 普通用户, got " + drawer.value);
    check(!drawer.forbidden, "rendered page should not contain 功能角色");
    check(drawer.employeeLabel === "SSO_ID", "员工工号 label should stay, got " + drawer.employeeLabel);
    check(!drawer.customerFieldPresent && drawer.employeeReadonly && drawer.employeeDisabled && !drawer.ssoButtonPresent, "drawer should show readonly SSO_ID without employee info or SSO login");

    const saved = await evaluate(`(() => {
      const select = document.getElementById("uf-account-type");
      const admin = Array.from(select.options).find((option) => option.textContent.trim() === "管理员");
      select.value = admin.value;
      document.getElementById("btn-save-user").click();
      const row = Array.from(document.querySelectorAll("#user-tbody tr")).find((tr) => tr.children[1].textContent.trim() === "yinyue");
      return {
        accountType: row ? row.children[6].textContent.trim() : "",
        drawerOpen: document.getElementById("modal-user").classList.contains("show"),
      };
    })()`);
    check(saved.accountType === "管理员", "saving 账号类型 should update the list column, got " + saved.accountType);
    check(!saved.drawerOpen, "saving should close the user drawer");

    const created = await evaluate(`(() => {
      document.getElementById("btn-create-user").click();
      const select = document.getElementById("uf-account-type");
      return {
        title: document.getElementById("user-modal-title").textContent.trim(),
        value: select.selectedOptions[0] ? select.selectedOptions[0].textContent.trim() : "",
        passwordVisible: document.getElementById("uf-password-row").style.display !== "none",
      };
    })()`);
    check(created.title === "新增用户", "create drawer title should stay 新增用户, got " + created.title);
    check(created.value === "普通用户", "new users should default to 普通用户, got " + created.value);
    check(created.passwordVisible, "create flow should still ask for a password");

    const kb = await evaluate(`(() => {
      document.querySelector('[data-page="kb-perm"]').click();
      const headers = Array.from(document.querySelectorAll("#page-kb-perm thead th")).map((th) => th.textContent.trim());
      const text = document.getElementById("page-kb-perm").innerText;
      return {
        headers,
        hasEditor: text.includes("编辑者"),
        hasViewer: text.includes("使用者"),
        hasOwner: text.includes("所有者"),
        forbidden: document.documentElement.innerHTML.includes("功能角色"),
      };
    })()`);
    check(
      kb.headers.join(" / ") === "成员 / 组织信息 / 角色 / 操作",
      "knowledge-base columns should stay unchanged, got " + kb.headers.join(" / ")
    );
    check(kb.hasEditor && kb.hasViewer && kb.hasOwner, "knowledge-base resource roles should stay 编辑者 / 使用者 / 所有者");
    check(!kb.forbidden, "knowledge-base page should not introduce 功能角色");

    const posts = await evaluate(`(() => {
      document.querySelector('[data-close="modal-user"]').click();
      const input = document.getElementById("user-search");
      input.value = "zhangwei";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const zhangRow = Array.from(document.querySelectorAll("#user-tbody tr")).find((tr) => tr.children[1].textContent.trim() === "zhangwei");
      const partCell = zhangRow.children[5];
      const partTime = partCell.textContent.trim();
      const partChildren = partCell.children.length;
      document.querySelector("#user-tbody [data-view]").click();
      const drawerText = document.getElementById("user-form").innerText;
      document.querySelector('[data-close="modal-user"]').click();
      input.value = "liuyang";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const emptyRow = document.querySelector("#user-tbody tr");
      const empty = {
        org: emptyRow.children[4].textContent.trim(),
        partTime: emptyRow.children[5].textContent.trim(),
      };
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const root = Array.from(document.querySelectorAll("#org-tree .tree-label")).find((el) => el.textContent === "星河科技集团").closest(".tree-row");
      root.click();
      document.getElementById("org-filter-confirm").click();
      const rootAccounts = Array.from(document.querySelectorAll("#user-tbody tr")).map((tr) => tr.children[1].textContent.trim()).sort();
      root.click();
      document.getElementById("org-filter-confirm").click();
      return { partTime, partChildren, drawerText, empty, rootAccounts };
    })()`);
    check(
      posts.partTime === "销售部 / 销售经理、人力资源部 / HRBP" && posts.partChildren === 0,
      "张伟 兼岗信息 should be one plain-text cell, got " + posts.partTime
    );
    check(
      !posts.drawerText.includes("主要岗位") && !posts.drawerText.includes("兼职岗") && !posts.drawerText.includes("主副岗"),
      "张伟 user info should not render posts"
    );
    check(
      posts.empty.org === "-" && posts.empty.partTime === "-" && !posts.empty.org.includes("星河"),
      "a user with no organization should show - rather than the root name, got " + JSON.stringify(posts.empty)
    );
    check(
      posts.rootAccounts.includes("liuyang") && !posts.rootAccounts.includes("zhangwei") && !posts.rootAccounts.includes("wangqiang"),
      "root filter includes users with no organization and not descendant members, got " + JSON.stringify(posts.rootAccounts)
    );

    const syncOnly = await evaluate(`(() => {
      document.querySelector('[data-page="org-users"]').click();
      document.querySelectorAll("#org-tree .tree-row.active").forEach((row) => row.click());
      document.getElementById("org-filter-confirm").click();
      const search = document.getElementById("user-search");
      search.value = "zhangwei";
      search.dispatchEvent(new Event("input"));
      document.querySelector("#user-tbody [data-view]").click();
      const field = document.getElementById("uf-employee-no");
      const before = field.value;
      field.value = "NO-MANUAL-SSO";
      field.dispatchEvent(new FocusEvent("blur"));
      document.getElementById("uf-name").value = "张伟更新";
      document.getElementById("btn-save-user").click();
      document.querySelector("#user-tbody [data-view]").click();
      const saved = field.value;
      const savedName = document.getElementById("uf-name").value;
      document.getElementById("btn-create-user").click();
      const createReadonly = field.readOnly;
      const createDisabled = field.disabled;
      field.value = "XH10029";
      document.getElementById("uf-name").value = "新用户";
      document.getElementById("uf-account").value = "sync-only-user";
      document.getElementById("uf-password").value = "secret1";
      document.getElementById("btn-save-user").click();
      search.value = "sync-only-user";
      search.dispatchEvent(new Event("input"));
      document.querySelector("#user-tbody [data-view]").click();
      const created = field.value;
      document.querySelector('[data-page="kb-perm"]').click();
      document.getElementById("btn-add-kb-auth").click();
      return { before, saved, savedName, createReadonly, createDisabled, created,
        modal: document.getElementById("modal-kb-auth").textContent,
        hint: document.getElementById("kb-auth-department-hint").textContent };
    })()`);
    check(syncOnly.before === "XH10021" && syncOnly.saved === "XH10021" && syncOnly.savedName === "张伟更新", "platform save must preserve synced SSO_ID while updating other fields");
    check(syncOnly.createReadonly && syncOnly.createDisabled && syncOnly.created === "", "new users must start with empty readonly SSO_ID");
    check(syncOnly.modal.includes("成员或部门") && !syncOnly.modal.includes("成员或组织"), "authorization picker should use 成员或部门");
    check(syncOnly.hint.includes("部门下的所有用户") && syncOnly.hint.includes("所选角色"), "authorization picker should explain department permissions");

    const refreshed = await evaluate(`(async () => {
      document.querySelector('[data-page="org-users"]').click();
      const search = document.getElementById("user-search");
      search.value = "zhangwei";
      search.dispatchEvent(new Event("input"));
      document.querySelector("#user-tbody [data-view]").click();
      window.__ssoAssertions["xinghe-sso|idp-zhangwei"].employeeNo = "XH10029";
      document.getElementById("btn-refresh-org").click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { number: document.getElementById("uf-employee-no").value,
        readonly: document.getElementById("uf-employee-no").readOnly,
        disabled: document.getElementById("uf-employee-no").disabled };
    })()`);
    check(refreshed.number === "XH10029" && refreshed.readonly && refreshed.disabled, "customer synchronization should still update the readonly SSO_ID");

    const syncLabel = await evaluate(`(() => {
      const button = document.getElementById("btn-org-sync-details");
      button.click();
      const title = document.getElementById("org-sync-modal-title").textContent.trim();
      const open = document.getElementById("modal-org-sync").classList.contains("show");
      const demo = document.querySelector(".org-sync-demo p").textContent;
      document.querySelector('#modal-org-sync [data-close="modal-org-sync"]').click();
      return { button: button.textContent.trim(), title, open, demo };
    })()`);
    check(syncLabel.button === "组织同步记录", "toolbar sync entry should read 组织同步记录, got " + syncLabel.button);
    check(syncLabel.open && syncLabel.title === "组织同步记录", "sync dialog heading should read 组织同步记录, got " + syncLabel.title);
    check(syncLabel.demo.includes("组织同步记录"), "demo copy should use 组织同步记录, got " + syncLabel.demo);

  });

  if (failures.length) {
    console.error(failures.map((message) => "- " + message).join("\n"));
    process.exit(1);
  }
  console.log("user list org column and customer-info search tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
