const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const storageKey = 'org-admin-sync-poc-v1';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];

function loadPage({ stored, syncDelay = 25, tree } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.message));
  const dom = new JSDOM(html, {
    url: 'https://babysharpyin.github.io/org-admin-poc/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__orgSyncDelayMs = syncDelay;
      if (stored) window.localStorage.setItem(storageKey, stored);
      if (tree) window.__publishedOrgTree = tree;
    },
  });
  const { window } = dom;
  const { document } = window;
  const get = (id) => {
    const element = document.getElementById(id);
    assert(element, `Missing control: ${id}`);
    return element;
  };
  const start = (source, scenario) => {
    assert.equal(typeof window.__orgSyncDemo?.start, 'function', 'async organization task entry must exist');
    return window.__orgSyncDemo.start(source, scenario);
  };
  const text = (id) => get(id).textContent.trim();
  const treeText = () => text('org-tree');
  const openDetails = () => {
    const entry = get('btn-org-sync-details');
    assert.equal(entry.hidden, false, 'latest task progress entry must be visible');
    assert.equal(entry.disabled, false, 'progress entry must remain clickable');
    assert.equal(entry.textContent.trim(), '组织同步记录');
    entry.click();
    assert(get('modal-org-sync').classList.contains('show'), 'details dialog should open');
  };
  const closeDetails = () => {
    const close = get('modal-org-sync').querySelector('[data-close="modal-org-sync"]');
    assert(close, 'details dialog must have a close control');
    close.click();
  };
  const storedTask = () => window.localStorage.getItem(storageKey);
  const assertHealthy = () => assert.deepEqual(errors, [], 'page should not raise uncaught script errors');
  return { dom, window, document, get, start, text, treeText, openDetails, closeDetails, storedTask, assertHealthy };
}

async function waitUntil(predicate, message, timeout = 1000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(message);
    await delay(10);
  }
}

async function completed(page) {
  await waitUntil(() => !['running', 'publishing'].includes(page.get('btn-refresh-org').dataset.status), 'task should leave its running phase');
  page.assertHealthy();
}

async function test(name, run) {
  try {
    await run();
    console.log('ok - ' + name);
  } catch (error) {
    failures.push(name);
    console.error('not ok - ' + name + ': ' + error.message);
  }
}

async function main() {
  // A missing entry point is a production failure, rather than a test harness error.
  const baseline = loadPage();
  try {
    assert.equal(typeof baseline.window.__orgSyncDemo?.start, 'function', 'async organization task entry must exist');
    assert.equal(baseline.text('org-sync-modal-title'), '组织同步记录', 'progress modal must use a single consistent title');
    for (const id of ['org-sync-row', 'org-sync-status', 'org-sync-detail-summary', 'org-sync-detail-count', 'org-sync-detail-users', 'org-sync-detail-permission', 'org-sync-detail-note']) {
      assert.equal(baseline.document.getElementById(id), null, `${id} must be removed from the compact interface`);
    }
    baseline.assertHealthy();
  } finally {
    baseline.dom.window.close();
  }


  await test('independent progress entry exposes an empty task state before any sync', async () => {
    const page = loadPage();
    try {
      assert.equal(page.text('btn-refresh-org'), '刷新组织');
      assert.equal(page.text('btn-org-sync-details'), '组织同步记录');
      assert.equal(page.get('btn-refresh-org').disabled, false);
      page.openDetails();
      assert.match(page.text('org-sync-detail-status'), /暂无同步任务/);
      assert.equal(page.text('org-sync-detail-source'), '—');
      assert.equal(page.get('btn-org-sync-confirm').hidden, true);
      assert.equal(page.get('btn-org-sync-cancel').hidden, true);
      assert.equal(page.document.getElementById('btn-org-sync-retry'), null);
      assert.equal(page.get('btn-refresh-org').dataset.status, '', 'viewing empty progress cannot start a task');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('records use the synchronization summary heading', async () => {
    const page = loadPage();
    try {
      page.openDetails();
      assert.equal(page.text('org-sync-brief-title'), '同步摘要');
      assert(!page.get('modal-org-sync').textContent.includes('AGENT 简报'));
    } finally { page.dom.window.close(); }
  });

  for (const source of ['manual', 'scheduled']) {
    for (const scenario of ['success', 'unchanged', 'pending', 'failure']) {
      await test(`${source} ${scenario} callback updates records without popup or toast`, async () => {
        const page = loadPage();
        try {
          page.start(source, scenario);
          if (source === 'manual') assert.match(page.text('toast-wrap'), /后台处理|同步任务/, 'explicit start retains immediate feedback');
          page.get('toast-wrap').replaceChildren();
          await completed(page);
          assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'callbacks never open records automatically');
          assert.equal(page.text('toast-wrap'), '', 'async callback must not add a floating notification');
          page.openDetails();
          assert.equal(page.get('org-sync-detail-status').dataset.status, scenario, 'latest callback result must be available in records');
          assert.equal(page.text('org-sync-detail-status'), { success: '成功', unchanged: '成功', pending: '待确认', failure: '失败' }[scenario]);
          page.assertHealthy();
        } finally { page.dom.window.close(); }
      });
    }
  }

  await test('failure indicator remains beside records after reading and clears on a new task', async () => {
    const page = loadPage();
    try {
      assert.equal(page.get('org-sync-failure-icon').hidden, true);
      page.start('scheduled', 'failure'); await completed(page);
      assert.equal(page.get('org-sync-failure-icon').hidden, false);
      page.openDetails(); page.closeDetails();
      assert.equal(page.get('org-sync-failure-icon').hidden, false, 'reading failure does not resolve the failed result');
      page.start('scheduled', 'success');
      assert.equal(page.get('org-sync-failure-icon').hidden, true, 'new task supersedes the failure indicator');
      await completed(page); page.openDetails();
      assert.equal(page.get('org-sync-detail-status').dataset.status, 'success');
      assert.equal(page.get('org-sync-failure-icon').hidden, true);
      assert.match(page.text('org-sync-detail-brief'), /新业务部/);
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('a failed approved publication stays open for inspection', async () => {
    const page = loadPage();
    try {
      const before = page.treeText();
      page.start('scheduled', 'pending'); await completed(page); page.openDetails();
      page.window.__orgPublishDown = true;
      page.get('btn-org-sync-confirm').click(); page.get('btn-confirm-ok').click();
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'failure');
      assert.equal(page.get('modal-org-sync').classList.contains('show'), true, 'failed publication must retain its failure details');
      assert.equal(page.treeText(), before);
      assert.equal(page.get('org-sync-failure-icon').hidden, false);
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('comparison brief uses actual renamed and moved nodes from the two snapshots', async () => {
    const match = html.match(/const DEFAULT_ORG_TREE = ([\s\S]*?);\s+let orgTree/);
    assert(match, 'initial tree fixture must be available');
    const tree = new Function('return (' + match[1] + ')')();
    const productionCompany = tree[0].children[0];
    const research = productionCompany.children.find((node) => node.id === 'd2');
    research.name = '研发中心';
    const moved = research.children.splice(research.children.findIndex((node) => node.id === 'p8'), 1)[0];
    tree[0].children[1].children[0].children.push(moved);
    const page = loadPage({ tree });
    try {
      page.start('manual', 'success');
      await completed(page);
      page.openDetails();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'success');
      const brief = page.text('org-sync-detail-brief');
      assert.match(brief, /研发中心/, 'renamed node must appear in the report');
      assert.match(brief, /产品经理/, 'moved node must appear in the report');
      assert.match(brief, /销售部/, 'move destination must appear in the report');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('failed task is view-only with no retry action', async () => {
    const page = loadPage();
    try {
      page.start('scheduled', 'failure'); await completed(page); page.openDetails();
      assert.equal(page.document.getElementById('btn-org-sync-retry'), null);
      assert.equal(page.get('btn-org-sync-close').hidden, false);
      assert.equal(page.get('btn-refresh-org').disabled, false);
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('collapse all includes the root and expansion restores the whole tree', async () => {
    const page = loadPage();
    try {
      const button = () => page.document.querySelector('#org-tree .tree-expand-all');
      button().click();
      assert.equal(button().getAttribute('aria-label'), '折叠全部');
      button().click();
      assert(page.document.querySelector('#org-tree > .tree-node > .tree-children').classList.contains('collapsed'));
      button().click();
      assert.equal(page.document.querySelectorAll('#org-tree .tree-children.collapsed').length, 0);
      assert.equal(page.document.querySelector('.org-pane'), null, 'organization tree is a list filter, not a side pane');
      assert(page.document.querySelector('#page-org-users #org-filter #org-tree'), 'organization tree stays in the user-list filter');
      assert(page.document.querySelector('#page-org-users .org-sync-demo'), 'demo controls stay on the user list');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('users without organization belong to the root in display and organization filters', async () => {
    const page = loadPage();
    try {
      const search = page.get('user-search');
      search.value = 'liuyang';
      search.dispatchEvent(new page.window.Event('input'));
      const cell = page.document.querySelector('#user-tbody .org-cell');
      assert.equal(cell?.textContent.trim(), '-', 'user without an organization must display -');
      const confirmFilter = () => page.get('org-filter-confirm').click();
      const root = [...page.document.querySelectorAll('#org-tree .tree-label')].find((label) => label.textContent === '星河科技集团')?.closest('.tree-row');
      assert(root, 'root filter must exist');
      root.click();
      confirmFilter();
      assert(page.text('user-tbody').includes('liuyang'), 'root filter must actually include the user');
      root.click();
      confirmFilter();
      const department = [...page.document.querySelectorAll('#org-tree .tree-label')].find((label) => label.textContent === '研发部')?.closest('.tree-row');
      assert(department, 'department filter must exist');
      department.click();
      confirmFilter();
      assert(!page.text('user-tbody').includes('liuyang'), 'no-organization users must not appear under child departments');
      page.get('btn-create-user').click();
      page.get('uf-name').value = '无组织新用户';
      page.get('uf-account').value = 'root-user-test';
      page.get('uf-password').value = 'secret1';
      page.get('btn-save-user').click();
      search.value = 'root-user-test';
      search.dispatchEvent(new page.window.Event('input'));
      const selected = page.document.querySelector('#org-tree .tree-row.active');
      if (selected) selected.click();
      confirmFilter();
      assert.equal(page.document.querySelector('#user-tbody .org-cell')?.textContent.trim(), '-', 'new user without organization must display -');
      const partCell = page.document.querySelector('#user-tbody .part-time-cell');
      assert.equal(partCell?.textContent.trim(), '-', 'new user without a part-time post must display -');
      const rootAgain = [...page.document.querySelectorAll('#org-tree .tree-label')].find((label) => label.textContent === '星河科技集团')?.closest('.tree-row');
      rootAgain.click();
      confirmFilter();
      assert(page.text('user-tbody').includes('root-user-test'), 'new user without organization must appear under the root filter');
      rootAgain.click();
      confirmFilter();
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('manual refresh runs in the background and publishes only after completion', async () => {
    const page = loadPage({ syncDelay: 80 });
    try {
      const before = page.treeText();
      page.get('btn-refresh-org').click();
      assert.equal(page.get('btn-refresh-org').disabled, true, 'running task disables starting another refresh');
      assert.equal(page.text('btn-refresh-org'), '刷新组织', 'refresh label must remain fixed');
      assert.equal(page.get('btn-org-sync-details').hidden, false, 'active task has a separate progress entry');
      page.openDetails();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'running', 'opening progress must not replace the running task');
      assert.equal(page.text('org-sync-detail-status'), '执行中');
      page.closeDetails();
      assert.equal(page.treeText(), before, 'running task must keep the published tree');
      page.document.querySelector('[data-page="kb-perm"]').click();
      await completed(page);
      assert(['success', 'unchanged'].includes(page.get('btn-refresh-org').dataset.status), 'completion should be recorded after leaving the page');
      assert.equal(page.get('org-sync-dot').hidden, false, 'unseen completion should leave a sidebar dot');
      page.document.querySelector('[data-page="org-users"]').click();
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, true, 'normal success is view-only');
      assert.equal(page.get('org-sync-dot').hidden, true, 'reading a normal result should clear its unread dot');
    } finally { page.dom.window.close(); }
  });

  await test('manual pending demo after a successful demo still requires explicit administrator confirmation', async () => {
    const page = loadPage({ syncDelay: 80 });
    const startDemo = (source, scenario) => {
      page.get('org-sync-demo-source').value = source;
      page.get('org-sync-demo-result').value = scenario;
      page.get('org-sync-demo-start').click();
    };
    try {
      startDemo('manual', 'success');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'success');
      const before = page.treeText();
      const usersBefore = page.text('user-tbody');
      assert(before.includes('新业务部'), 'reproduction must first add the small trailing department');
      startDemo('manual', 'pending');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'pending fixture must not publish a small trailing-node removal');
      assert.equal(page.treeText(), before, 'pending task must preserve the latest published tree');
      assert.equal(page.text('user-tbody'), usersBefore, 'pending task must preserve current user memberships');
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'manual pending completion must not open a dialog automatically');
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, false);
      assert.equal(page.get('btn-org-sync-cancel').hidden, false);
      assert.doesNotMatch(page.text('org-sync-detail-brief'), /确认|审核|生效|人工处理|已取消|请稍候/);
      page.get('btn-org-sync-cancel').click();
      assert.equal(page.treeText(), before, 'cancelling keeps the latest successful tree');
      assert.equal(page.text('user-tbody'), usersBefore);
      startDemo('manual', 'pending');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'pending demo must remain repeatable after cancellation');
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'repeated manual pending completion stays silent');
      page.openDetails();
      page.get('btn-org-sync-confirm').click();
      assert(page.get('modal-confirm').classList.contains('show'));
      page.get('btn-confirm-ok').click();
      assert.equal(page.treeText(), before, 'confirmation must publish asynchronously');
      await waitUntil(() => page.get('btn-refresh-org').dataset.status === 'success', 'confirmed repeated demo should publish');
      assert.notEqual(page.treeText(), before);
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'approved update closes records after publication succeeds');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('scheduled pending demo after a successful demo remains protected without auto-opening a dialog', async () => {
    const page = loadPage();
    try {
      page.start('manual', 'success');
      await completed(page);
      const before = page.treeText();
      page.start('scheduled', 'pending');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending');
      assert.equal(page.treeText(), before);
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'scheduled completion must stay available via notification and records');
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, false);
      assert.equal(page.get('btn-org-sync-cancel').hidden, false);
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('supplied JSON still follows its actual protection threshold rather than the pending fixture label', async () => {
    const match = html.match(/const DEFAULT_ORG_TREE = ([\s\S]*?);\s+let orgTree/);
    assert(match, 'initial tree fixture must be available');
    const tree = new Function('return (' + match[1] + ')')();
    tree[0].children.push({ id: 'external-small-addition', name: '外部新增部门', type: 'dept' });
    const page = loadPage({ tree });
    try {
      page.start('manual', 'pending');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'success', 'provided JSON with a minor change must retain the real threshold');
      assert(page.treeText().includes('外部新增部门'));
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'normal updates do not prompt for review');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('a pending candidate preserves published data until explicit confirmation', async () => {
    const page = loadPage();
    try {
      const before = page.treeText();
      const usersBefore = page.text('user-tbody');
      page.start('manual', 'pending');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending');
      assert.equal(page.treeText(), before, 'pending candidate cannot replace the published tree');
      assert.equal(page.text('user-tbody'), usersBefore, 'pending candidate must preserve published member relationships');
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, false);
      assert.equal(page.get('btn-org-sync-cancel').hidden, false, 'pending task must offer actual cancellation');
      const pendingBrief = page.text('org-sync-detail-brief');
      assert.match(pendingBrief, /星河数据子公司/, 'brief must name the actual removed branch');
      assert.match(pendingBrief, /33.3|三分之一/, 'brief must explain the significant decrease');
      assert.doesNotMatch(pendingBrief, /确认|审核|生效|人工处理|已取消|请稍候/, 'summary contains data differences only');
      page.closeDetails();
      assert.equal(page.treeText(), before, 'closing details is not consent');
      assert.equal(page.get('org-sync-dot').hidden, false, 'pending dot must survive reading/closing details');
      page.openDetails();
      page.get('btn-org-sync-confirm').click();
      assert.equal(page.get('modal-confirm').classList.contains('show'), true, 'publishing requires second confirmation');
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending');
      page.get('modal-confirm').querySelector('[data-close]').click();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'cancelling second confirmation keeps pending state');
      assert.equal(page.treeText(), before);
      page.get('btn-org-sync-confirm').click();
      page.get('btn-confirm-ok').click();
      assert.equal(page.text('org-sync-detail-status'), '执行中', 'publication shares the running state label');
      assert.equal(page.treeText(), before, 'confirmed task must finish async publication before replacing the tree');
      await waitUntil(() => page.get('btn-refresh-org').dataset.status === 'success', 'confirmed candidate should publish');
      assert.notEqual(page.treeText(), before, 'confirmed candidate should update actual tree content');
      assert.equal(page.get('modal-org-sync').classList.contains('show'), false, 'successful approval automatically closes the records dialog');
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, true, 'already published result becomes view-only');
      assert.match(page.text('org-sync-detail-brief'), /星河数据子公司/, 'published task must retain its comparison report');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  for (const scenario of ['success', 'failure', 'unchanged']) {
    await test(`${scenario} result has details without a confirmation action`, async () => {
      const page = loadPage();
      try {
        const before = page.treeText();
        const usersBefore = page.text('user-tbody');
        page.start('scheduled', scenario);
        await completed(page);
        page.openDetails();
        assert.equal(page.get('btn-org-sync-confirm').hidden, true);
        assert.equal(page.get('btn-org-sync-cancel').hidden, true, 'finished task has no pending approval action');
        const brief = page.text('org-sync-detail-brief');
        assert(brief.length > 10, 'terminal task needs a concise natural language brief');
        assert.doesNotMatch(brief, /生效|人工处理|已取消|请确认|请重新|请稍候/, 'task state and instructions stay outside the summary');
        assert.equal(page.document.getElementById('btn-org-sync-retry'), null, 'records do not offer a retry action');
        if (scenario === 'success') assert.match(brief, /新业务部/, 'success brief must use actual added node name');
        if (scenario === 'unchanged') assert.match(brief, /无变化|未发现/, 'unchanged brief must describe comparison outcome');
        if (scenario === 'failure') assert.match(brief, /失败|无法|未完成/, 'failure brief must explain why comparison did not finish');
        assert.equal(page.text('btn-refresh-org'), '刷新组织', 'finished task releases manual refresh');
        assert.equal(page.document.getElementById('org-sync-row'), null, 'finished task should not keep a separate notification row');
        assert.equal(page.get('btn-org-sync-details').hidden, false, 'finished task should retain a compact details entry');
        if (scenario === 'failure' || scenario === 'unchanged') {
          assert.equal(page.treeText(), before, `${scenario} must not change the published tree`);
          assert.equal(page.text('user-tbody'), usersBefore, `${scenario} must preserve published member relationships`);
        }
        assert.equal(page.text('org-sync-detail-source'), '系统', 'details must identify the system trigger');
        page.assertHealthy();
      } finally { page.dom.window.close(); }
    });
  }

  await test('cancelling a pending update keeps published data and permits another synchronization', async () => {
    const page = loadPage();
    try {
      const before = page.treeText();
      const usersBefore = page.text('user-tbody');
      page.start('manual', 'pending');
      await completed(page);
      page.openDetails();
      page.get('btn-org-sync-cancel').click();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'cancelled', 'cancel must resolve the pending task');
      assert.equal(page.treeText(), before, 'cancel must preserve published organizations');
      assert.equal(page.text('user-tbody'), usersBefore, 'cancel must preserve published member relationships');
      assert.equal(page.get('btn-refresh-org').disabled, false, 'cancel must release the refresh action');
      assert.equal(page.get('org-sync-dot').hidden, true, 'cancel must clear the pending indicator');
      page.openDetails();
      assert.equal(page.get('btn-org-sync-confirm').hidden, true, 'cancelled candidate cannot be published later');
      assert.equal(page.text('org-sync-detail-status'), '取消');
      assert.equal(page.get('btn-org-sync-cancel').hidden, true);
      assert.match(page.text('org-sync-detail-brief'), /星河数据子公司/, 'cancelled task retains the comparison of its discarded update');
      page.closeDetails();
      page.start('manual', 'success');
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'success', 'a fresh demo should run after cancellation');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('reloading always restores initial demo data and discards legacy persisted state', async () => {
    let page = loadPage();
    try {
      const before = page.treeText();
      const usersBefore = page.text('user-tbody');
      page.start('manual', 'success');
      await completed(page);
      assert.notEqual(page.treeText(), before, 'demo must first change actual organization data');
      page.document.querySelector('#user-tbody [data-view]').click();
      page.get('uf-name').value = '刷新前的修改';
      page.get('btn-save-user').click();
      assert(page.text('user-tbody').includes('刷新前的修改'), 'demo user edit should be visible before reload');
      assert(page.storedTask() === null, 'demo changes must not be persisted');
      page.dom.window.close();
      const legacy = JSON.stringify({ task: { status: 'pending', source: 'scheduled', startedAt: Date.now(), stats: { before: 21, after: 1 } }, tree: [{ id: 'c1', name: '旧演示数据', type: 'company' }], users: [], kbMembers: [], lastSuccessAt: Date.now() });
      page = loadPage({ stored: legacy });
      assert.equal(page.treeText(), before, 'reload must restore initial organization data');
      assert.equal(page.text('user-tbody'), usersBefore, 'reload must restore initial users');
      assert.equal(page.get('btn-refresh-org').dataset.status, '', 'reload must discard old task results');
      assert.equal(page.text('btn-refresh-org'), '刷新组织', 'reload restores refresh action');
      assert.equal(page.get('btn-org-sync-details').hidden, false, 'progress entry remains available before the first task');
      page.openDetails();
      assert.match(page.text('org-sync-detail-status'), /暂无同步任务/, 'reset leaves an empty progress state');
      assert.equal(page.get('org-sync-dot').hidden, true);
      assert.equal(page.get('btn-refresh-org').disabled, false);
      assert.equal(page.storedTask(), null, 'obsolete local state must be removed');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('duplicate triggers do not replace running or pending tasks', async () => {
    const page = loadPage({ syncDelay: 80 });
    try {
      page.start('manual', 'pending');
      page.start('scheduled', 'success');
      page.openDetails();
      assert.match(page.text('org-sync-detail-source'), /admin/, 'duplicate execution cannot replace the original trigger');
      page.closeDetails();
      await completed(page);
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'running candidate must not be replaced');
      page.start('scheduled', 'success');
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'new execution must not overwrite an unconfirmed result');
      page.openDetails();
      assert.match(page.text('org-sync-detail-source'), /admin/);
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('scheduled tasks use the independent progress button throughout the task lifecycle', async () => {
    const page = loadPage({ syncDelay: 80 });
    try {
      page.start('scheduled', 'pending');
      assert.equal(page.text('btn-refresh-org'), '刷新组织');
      assert.equal(page.get('btn-refresh-org').disabled, true);
      assert.equal(page.get('btn-org-sync-details').hidden, false);
      page.openDetails();
      const started = page.text('org-sync-detail-start');
      assert.equal(page.text('org-sync-detail-source'), '系统');
      page.closeDetails();
      await completed(page);
      page.openDetails();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'pending', 'progress click must preserve pending task');
      assert.equal(page.text('org-sync-detail-start'), started, 'same button must retain the latest scheduled task');
      page.get('btn-org-sync-cancel').click();
      assert.equal(page.text('btn-refresh-org'), '刷新组织');
      assert.equal(page.get('btn-org-sync-details').hidden, false);
      page.openDetails();
      assert.match(page.text('org-sync-detail-status'), /取消/);
      assert.equal(page.text('org-sync-detail-start'), started);
      page.closeDetails();
      page.get('btn-refresh-org').click();
      assert.equal(page.get('btn-refresh-org').dataset.status, 'running', 'released refresh button starts the next task');
      page.openDetails();
      assert.match(page.text('org-sync-detail-source'), /admin/, 'new task replaces the prior scheduled result');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  await test('a supplied customer tree changes actual nodes on successful publication', async () => {
    const tree = [{ id: 'c1', name: '星河科技集团', type: 'company', children: [{ id: 'd-new', name: '异步发布部门', type: 'dept' }] }];
    const page = loadPage({ tree });
    try {
      const before = page.treeText();
      page.start('manual', 'success');
      await completed(page);
      // A large drop must still obey protection, even if the success fixture was selected.
      if (page.get('btn-refresh-org').dataset.status === 'pending') {
        page.openDetails();
        page.get('btn-org-sync-confirm').click();
        assert(page.get('modal-confirm').classList.contains('show'));
        page.get('btn-confirm-ok').click();
        await waitUntil(() => page.get('btn-refresh-org').dataset.status === 'success', 'candidate should finish publishing');
      }
      assert.notEqual(page.treeText(), before);
      assert(page.treeText().includes('异步发布部门'), 'actual customer nodes must render');
      page.assertHealthy();
    } finally { page.dom.window.close(); }
  });

  for (const [name, tree] of [
    ['empty tree', []],
    ['orphan parent', [{ id: 'c1', name: '根节点', children: [{ id: 'd-orphan', name: '孤儿节点', parentCustomerOrgId: 'missing-parent' }] }]],
    ['duplicate node', [{ id: 'c1', name: '根节点', children: [{ id: 'c1', name: '重复节点' }] }]],
  ]) {
    await test(`${name} is rejected without a publish override`, async () => {
      const page = loadPage({ tree });
      try {
        const before = page.treeText();
        page.start('manual', 'success');
        await completed(page);
        assert.equal(page.get('btn-refresh-org').dataset.status, 'failure');
        assert.equal(page.treeText(), before, 'invalid data must keep the published tree');
        page.openDetails();
        assert.equal(page.get('btn-org-sync-confirm').hidden, true, 'invalid data cannot be force-published');
        page.assertHealthy();
      } finally { page.dom.window.close(); }
    });
  }

  if (failures.length) throw new Error(`${failures.length} async organization regression(s) failed`);
  console.log('async organization sync tests passed');
}

main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
